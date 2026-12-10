import { expect } from 'chai'
import zlib from 'node:zlib'
import { officeText, walkXml, attr, docxText, sheetText, sharedStrings, odfText, MAX_OUT } from '../../src/pages/p2p/ai-chat/office.js'
import { openZip, MAX_ENTRY_BYTES } from '../../src/pages/p2p/ai-chat/zip.js'

// A ZIP file as Office writes them: each entry deflated (or stored), with a
// central directory at the end. `lie` claims another unpacked size.
function zip (entries, { method = 8, flags = 0, lie = null, zip64 = false } = {}) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, content] of Object.entries(entries)) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const data = method === 8 ? zlib.deflateRawSync(raw) : raw
    const nameBytes = Buffer.from(name, 'utf8')
    const size = lie ?? raw.length
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags | 0x800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(size, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    locals.push(local, nameBytes, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags | 0x800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(size, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBytes)
    offset += 30 + nameBytes.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  const count = Object.keys(entries).length
  end.writeUInt16LE(zip64 ? 0xffff : count, 8)
  end.writeUInt16LE(zip64 ? 0xffff : count, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, cd, end]))
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
// A row keeps at most this many cells (office.js MAX_COLUMNS).
const MAX_COLUMNS_SEEN = 1024

// Column letters for a 0-based column: 0 is A, 26 is AA.
function col (n) {
  let s = ''
  for (n += 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

async function refused (promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('expected it to be refused')
}

describe('AI Chat: text from Office files', function () {
  it('reads a Word file: paragraphs, tabs, breaks and tables, not deleted text or field codes', async function () {
    const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W}><w:body>
<w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:t xml:space="preserve"> world &amp; friends</w:t></w:r></w:p>
<w:p><w:r><w:t>Name</w:t><w:tab/><w:t>Age</w:t><w:br/><w:t>next line</w:t></w:r></w:p>
<w:p><w:r><w:instrText>PAGE \\* MERGEFORMAT</w:instrText></w:r><w:del><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>`
    const text = await officeText(zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': doc }), 'docx')
    expect(text).to.equal('Hello world & friends\nName\tAge\nnext line\n\nA1\n\tB1')
    expect(text).to.not.include('gone')
    expect(text).to.not.include('MERGEFORMAT')
  })

  it('reads an Excel file: sheets by name, shared and inline strings, numbers and booleans in place', async function () {
    const files = {
      'xl/workbook.xml': '<workbook><sheets><sheet name="Prices" sheetId="1" r:id="rId1"/><sheet name="Empty" sheetId="2" r:id="rId2"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
      'xl/sharedStrings.xml': '<sst><si><t>Item</t></si><si><r><t>Pri</t></r><r><t>ce</t></r><rPh><t>ignored</t></rPh></si><si><t>Tea</t></si></sst>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>3.5</v></c><c r="D2" t="b"><v>1</v></c><c r="E2" t="inlineStr"><is><t>note</t></is></c></row></sheetData></worksheet>',
      'xl/worksheets/sheet2.xml': '<worksheet><sheetData/></worksheet>'
    }
    expect(await officeText(zip(files), 'xlsx')).to.equal('Sheet: Prices\nItem\tPrice\nTea\t\t3.5\tTRUE\tnote')
  })

  it('reads a PowerPoint file slide by slide, in the presentation\'s order', async function () {
    const slide = (words) => `<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${words}</a:t></a:r></a:p><a:p><a:r><a:t>more</a:t></a:r><a:br/><a:r><a:t>after break</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
    const files = {
      'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>',
      'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="rId2" Target="slides/slide1.xml"/><Relationship Id="rId3" Target="slides/slide2.xml"/></Relationships>',
      'ppt/slides/slide1.xml': slide('First made'),
      'ppt/slides/slide2.xml': slide('Shown first')
    }
    expect(await officeText(zip(files), 'pptx')).to.equal('Slide 1:\nShown first\nmore\nafter break\n\nSlide 2:\nFirst made\nmore\nafter break')
  })

  it('reads OpenDocument text, sheets and slides', async function () {
    const odt = '<office:document-content><office:body><office:text><text:h>Title</text:h><text:p>One<text:s text:c="3"/>two<text:tab/>three<text:line-break/>four</text:p><text:p>Note<office:annotation><text:p>hidden remark</text:p></office:annotation></text:p></office:text></office:body></office:document-content>'
    const text = await officeText(zip({ mimetype: 'application/vnd.oasis.opendocument.text', 'content.xml': odt }, { method: 0 }), 'odt')
    expect(text).to.equal('Title\nOne   two\tthree\nfour\nNote')

    const ods = '<office:document-content><office:body><office:spreadsheet><table:table table:name="Budget"><table:table-row><table:table-cell><text:p>Rent</text:p></table:table-cell><table:table-cell><text:p>900</text:p></table:table-cell><table:table-cell table:number-columns-repeated="1000"/></table:table-row><table:table-row table:number-rows-repeated="1048570"><table:table-cell table:number-columns-repeated="1024"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>'
    const sheet = await officeText(zip({ mimetype: 'application/vnd.oasis.opendocument.spreadsheet', 'content.xml': ods }), 'ods')
    expect(sheet).to.equal('Sheet: Budget\nRent\t900')

    const odp = '<office:document-content><office:body><office:presentation><draw:page><draw:frame><draw:text-box><text:p>Hello slides</text:p></draw:text-box></draw:frame><presentation:notes><text:p>speaker notes</text:p></presentation:notes></draw:page><draw:page><text:p>Second</text:p></draw:page></office:presentation></office:body></office:document-content>'
    expect(await officeText(zip({ mimetype: 'application/vnd.oasis.opendocument.presentation', 'content.xml': odp }), 'odp')).to.equal('Slide 1:\nHello slides\n\nSlide 2:\nSecond')
  })

  it('refuses a file of another kind than its name, or one saved with a password', async function () {
    expect((await refused(officeText(zip({ 'word/other.xml': '<x/>' }), 'docx'))).message).to.match(/Not a Word file/)
    expect((await refused(officeText(zip({ mimetype: 'application/vnd.oasis.opendocument.text', 'content.xml': '<x/>' }), 'ods'))).message).to.match(/Not an OpenDocument/)
    const locked = zip({ mimetype: 'application/vnd.oasis.opendocument.text', 'META-INF/manifest.xml': '<manifest:file-entry><manifest:encryption-data/></manifest:file-entry>', 'content.xml': '<x/>' })
    expect((await refused(officeText(locked, 'odt'))).code).to.equal('ERR_OFFICE_LOCKED')
    expect((await refused(officeText(zip({ 'word/document.xml': '<w:document/>' }, { flags: 1 }), 'docx'))).code).to.equal('ERR_OFFICE_LOCKED')
    expect((await refused(officeText(new Uint8Array([1, 2, 3]), 'docx'))).code).to.equal('ERR_OFFICE')
    expect((await refused(officeText(zip({ 'a.txt': 'x' }), 'zip'))).message).to.match(/Not an Office file/)
  })

  it('stops a ZIP bomb at the size limit, whatever size the file claims', async function () {
    // Packing 40 MB takes a moment.
    this.timeout(20000)
    // 40 MB of zeros packs into about 40 KB, and claims to be 10 bytes.
    const zeros = Buffer.alloc(MAX_ENTRY_BYTES + 8 * 1024 * 1024)
    const bomb = zip({ 'word/document.xml': zeros }, { lie: 10 })
    expect(bomb.length).to.be.below(200 * 1024)
    const err = await refused(officeText(bomb, 'docx'))
    expect(err.code).to.equal('ERR_OFFICE_SIZE')
    // One that says how large it is is refused before it is unpacked.
    const honest = zip({ 'word/document.xml': zeros })
    expect((await refused(officeText(honest, 'docx'))).code).to.equal('ERR_OFFICE_SIZE')
  })

  it('refuses ZIP64, broken directories and unknown compression', async function () {
    expect(() => openZip(zip({ 'a.xml': 'x' }, { zip64: true }))).to.throw(/ZIP64/)
    const broken = zip({ 'a.xml': 'x' })
    broken[broken.length - 6] = 0xff // the directory's offset points past the end
    expect(() => openZip(broken)).to.throw(/Broken/)
    const stored = zip({ 'a.xml': 'hello' }, { method: 0 })
    expect(new TextDecoder().decode(await openZip(stored).read('a.xml'))).to.equal('hello')
    const odd = zip({ 'a.xml': 'hello' }, { method: 0 })
    // Method 12 (bzip2) in the central directory.
    const at = odd.length - 22 - 46 - 'a.xml'.length + 10
    odd[at] = 12
    expect((await refused(openZip(odd).read('a.xml'))).code).to.equal('ERR_ZIP_METHOD')
    expect(await openZip(stored).read('missing.xml')).to.equal(null)
  })
})

describe('AI Chat: the XML reader', function () {
  it('decodes the five entities and numbered characters, and expands no other', function () {
    let out = ''
    walkXml('<a>&lt;b&gt; &amp; &quot;&apos; &#233;&#x1F389; &custom; <![CDATA[<raw> & kept]]></a>', { text (t) { out += t } })
    expect(out).to.equal('<b> & "\' é🎉 &custom; <raw> & kept')
  })

  it('walks tags with attributes, quoted > included, and tags that close at once', function () {
    const seen = []
    walkXml('<?xml version="1.0"?><!-- c --><r a="1 > 0"><b/><c x=\'y\'>t</c></r>', {
      open (name, attrs) { seen.push('+' + name + (attrs.trim() ? `(${attrs.trim()})` : '')) },
      close (name) { seen.push('-' + name) },
      text (t) { seen.push(t) }
    })
    expect(seen).to.deep.equal(['+r(a="1 > 0")', '+b', '-b', "+c(x='y')", 't', '-c', '-r'])
  })

  it('ends at a tag, comment or section that never ends', function () {
    let out = ''
    walkXml('<w:t>kept</w:t><a b="' + 'x'.repeat(200000) + '<w:t>never</w:t>', { text (t) { out += t } })
    expect(out).to.equal('kept')
    out = ''
    walkXml('one<!-- open<![CDATA[two', { text (t) { out += t } })
    expect(out).to.equal('one')
    out = ''
    walkXml('one<![CDATA[two<!--', { text (t) { out += t } })
    expect(out).to.equal('onetwo<!--')
  })

  it('reads hostile XML of 1 MB in one pass, well under a second each', function () {
    this.timeout(20000)
    const MB = 1024 * 1024
    const fill = (unit) => unit.repeat(Math.ceil(MB / unit.length))
    const hostile = {
      'open quotes': fill('<a "'),
      'quotes and tags': fill('<a"<a"'),
      'attributes with no end': fill('<a b=1 '),
      'open comments': fill('<!--'),
      'open sections': fill('<![CDATA['),
      'open declarations': fill('<!'),
      'open instructions': fill('<?'),
      'lone angle brackets': fill('< '),
      'names with no end': fill('<abc'),
      'entities with no end': '<w:t>' + fill('&a') + '</w:t>',
      'long names in entities': '<w:t>&' + fill('a') + '</w:t>',
      'spaces before a line end': '<w:t>' + fill(' ') + 'x</w:t>',
      'tabs in a sheet': '<row>' + fill('<c r="A1"><v>1</v></c>') + '</row>'
    }
    for (const [what, xml] of Object.entries(hostile)) {
      for (const read of [docxText, sheetText, odfText, (x) => walkXml(x, { open (n, a) { attr(a, 'r') } })]) {
        const start = performance.now()
        read(xml)
        expect(performance.now() - start, what).to.be.below(400)
      }
    }
  })

  it('keeps what it collects bounded, however the part is built', function () {
    // A row whose cells skip far to the right is padded only so far.
    const far = '<row>' + Array.from({ length: 300 }, (_, i) => `<c r="${col(i * 200)}1"><v>${i}</v></c>`).join('') + '</row>'
    expect(sheetText(far).split('\t').length).to.be.at.most(MAX_COLUMNS_SEEN)
    // Text past MAX_OUT is not gathered.
    const big = `<w:document ${W}><w:body><w:p><w:r><w:t>${'word '.repeat(600000)}</w:t></w:r></w:p></w:body></w:document>`
    expect(docxText(big).length).to.be.at.most(MAX_OUT)
  })

  it('has small readers that the file readers use', function () {
    expect(docxText(`<w:document ${W}><w:p><w:r><w:t>x</w:t></w:r></w:p></w:document>`)).to.equal('x')
    expect(sharedStrings('<sst><si><t>a</t></si><si/></sst>')).to.deep.equal(['a', ''])
    expect(sheetText('<row><c r="A1"><v>1</v></c><c r="ZZZ1"><v>far</v></c></row>')).to.equal('1')
    expect(odfText('<office:body><text:p>x</text:p></office:body>')).to.equal('x')
  })
})

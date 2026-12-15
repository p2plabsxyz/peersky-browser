// AI Chat answers questions about PeerSky from PeerSky's own help and docs,
// so its answers follow the app. First comes src/llm/help/desktop.md, short
// steps for doing things on a computer with the buttons' own names, then the
// docs. They ship with the app. They are split into sections by heading, and
// the few sections that best match the person's question go to the model
// with it, in the system message. Only AI Chat gets them (src/llm/index.js
// decides that), and only for a question about PeerSky.

import { promises as fs } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { askedToMake } from '@p2plabs/peer-llm/intent'
import { askedToSearch, asksAboutSelf } from '@p2plabs/peer-llm/web'

// The app's own folder: the repository in development, app.asar when packaged.
const APP_ROOT = fileURLToPath(new URL('../../', import.meta.url))

// The docs AI Chat reads. Each one ships with the app (package.json
// build.files). The list is fixed here: nothing a page or a prompt sends
// picks a file. `skip` leaves out a section with everything under it,
// `skipOwn` only its own text. Both match the start of a heading.
//
// Left out whole: docs/Theme.md (a protocol for app developers),
// docs/Logging.md and docs/Testing.md (for working on PeerSky), and the
// READMEs of AI Chat, Hyperdrive and PeerPad, which only link to these docs.
export const HELP_SOURCES = Object.freeze([
  // The steps, in the person's words. A section's app is the one its heading
  // names ("PeerChat: make a room"), and these come first.
  { file: 'src/llm/help/desktop.md', title: 'PeerSky help', steps: true, skipOwn: ['PeerSky help'] },
  { file: 'README.md', title: 'About PeerSky', tags: 'website github', skip: ['Development'] },
  { file: 'docs/README.md', title: 'PeerSky features', skipOwn: ['Peersky Browser Documentation'] },
  { file: 'docs/Settings.md', title: 'Settings', skip: ['Electron Integration', 'Settings API', 'UI Layout', 'Adding a New Setting', 'File Reference'] },
  { file: 'docs/Tabs.md', title: 'Tabs', skip: ['Benchmark', 'File Reference'] },
  { file: 'docs/SiteInfo.md', title: 'Site info', skip: ['Pages and IPC'] },
  { file: 'docs/LLM.md', title: 'AI and LLMs', tags: 'ai llm', skip: ['Examples of LLM usage', 'Developer API', 'LLM Memory API', 'Implementation'] },
  { file: 'docs/AI-Mesh.md', title: 'AI mesh', tags: 'aimesh', skip: ['The worker', 'Settings page IPC', 'Implementation'] },
  { file: 'docs/Extensions.md', title: 'Extensions', tags: 'extension', skip: ['Electron Integration', 'Extensions API', 'Developer Guide', 'File Reference'] },
  {
    file: 'docs/P2P.md',
    title: 'P2P apps',
    tags: 'p2p hyperdrive',
    skip: ['Publish to Hyper', 'Publish to IPFS', 'LLM-powered P2P apps', 'Start a Holesail server', 'Connect a client', 'Sync realtime state', 'Web3 protocol', 'Git Submodules'],
    skipOwn: ['Building P2P static apps', 'Real-time P2P apps', 'p2p-list.js']
  },
  { file: 'docs/BitTorrent.md', title: 'BitTorrent', tags: 'bittorrent torrent', skip: ['Architecture', 'API Endpoints'] },
  { file: 'docs/Backup.md', title: 'Link Device and backups', tags: 'linkdevice backup', skip: ['Implementation'] },
  { file: 'docs/Web3.md', title: 'Web3', tags: 'web3', skip: ['References'] },
  { file: 'PRIVACY.md', title: 'Privacy policy', tags: 'privacy' },
  { file: 'src/pages/p2p/p2pmd/README.md', title: 'P2PMD', tags: 'p2pmd', skip: ['Build a similar P2P realtime app'] },
  // Moderation details is how the filters are built, constants and files.
  { file: 'src/pages/p2p/peerchat/README.md', title: 'PeerChat', tags: 'peerchat', skip: ['Development', 'Moderation details'] },
  { file: 'src/pages/p2p/peertunes/README.md', title: 'PeerTunes', tags: 'peertunes', skip: ['Dev', 'License'] },
  { file: 'src/pages/p2p/wiki/README.md', title: 'Wiki', tags: 'wiki wikipedia ipfs' }
])

// Caps. A doc bigger than MAX_FILE_BYTES is read only that far. A section is
// cut into pieces of at most SECTION_CHARS. At most MAX_PICKS sections, and
// MAX_DOCS_BYTES of them, go with a question: about 2,000 tokens at four
// bytes a token, a quarter of the built-in engine's 8,192.
export const MAX_FILE_BYTES = 256 * 1024
export const MAX_INDEX_CHARS = 1024 * 1024
export const SECTION_CHARS = 1500
export const MAX_PICKS = 4
// An app's steps for a question none of whose words they match: its first
// few, which say what it is and how to start.
export const MAX_APP_PICKS = 4
export const MAX_DOCS_BYTES = 8000
// Docs go only where this much still fits beside the conversation.
export const MIN_DOCS_BYTES = 1000
// Only the start of a long question is read.
const MAX_QUESTION_CHARS = 2000
const MAX_QUESTION_TERMS = 48

// What AI Chat asks of every answer.
export const SHORT_ANSWERS = 'Keep answers short and to the point: a few sentences, or a short numbered list of steps when asked how to do something. Go into detail only when asked.'

// What comes before the docs. Pages on the web about other projects with
// the same name ("PeerChat" is a name others use too) are never the answer.
export const DOCS_INTRO = 'Below are parts of PeerSky\'s own help and docs that match the question. ' +
  'Use them only if the question is about PeerSky. Answer from them, with the steps and the names of the menus, buttons and pages they give. ' +
  'If they do not cover what was asked, say that PeerSky\'s help does not cover it and offer to search the web, instead of guessing. ' +
  'Never answer with other apps or projects that have the same name.'

// What a section is called in the prompt: its doc and its own heading, not
// the headings above it, which a small model reads as a menu to open. The
// help's steps go by their own heading: "PeerChat: make a room".
function heading (label) {
  const path = label.split(' > ')
  if (path[0] === 'PeerSky help' && path.length > 1) return `${path.at(-1)}:`
  return path.length > 1 ? `${path[0]} docs, part "${path.at(-1)}":` : `${path[0]} docs:`
}

// When a question is about PeerSky. A question that names PeerSky or one of
// its apps or protocols needs one section that scores SCORE_NAMED. One that
// names none needs a section that scores SCORE_UNNAMED, matches two of its
// words, and matches most of what it says (COVERAGE, its words weighed by
// how rare they are in the docs): "a good book about history" matches
// History but not the book. That section is one of the help's steps, which
// say what people ask in their words (on the phone they alone decide), or a
// docs section whose headings carry HEADING_SHARE of the question. The docs'
// text explains how things work in everyday words, so any question meets
// two of its words there: "Say hi in three words." matched AI Chat's docs,
// and AI Chat answered it with PeerSky's docs and no web search. A
// follow-up to a question that named an app needs a lower score, from any
// section.
const SCORE_NAMED = 4
const SCORE_UNNAMED = 6
const SCORE_FOLLOW_UP = 4
const COVERAGE = 0.6
const HEADING_SHARE = 0.35
// Sections that score less than this part of the best one stay out. An
// app's own steps are cut closer: a small model mixed the steps of the
// parts that came along.
const RELATIVE_CUTOFF = 0.5
const STEPS_CUTOFF = 0.7
// A section of the app the question names, and the opening of a doc, which
// says what it is about, count this much more.
const APP_BOOST = 1.5
const INTRO_BOOST = 1.2
// A section of the help's steps counts this much more than the docs.
const STEPS_BOOST = 1.5
// A heading word counts as much as this many words of text.
const HEADING_WEIGHT = 3
const K1 = 1.2
const B = 0.75

// Names that make a question about PeerSky, written as tokens come out of
// terms() below. APPS are the ones a doc is about (its tags).
const APPS = new Set(['p2pmd', 'peerchat', 'peertunes', 'peerpad', 'hyperdrive', 'aimesh', 'aichat', 'bittorrent',
  'torrent', 'web3', 'linkdevice', 'burntabs'].map(stem))
const NAMES = new Set([...APPS, ...['peersky', 'webtorrent', 'magnet', 'ipfs', 'ipns', 'hyper', 'holesail', 'p2p'].map(stem)])

// A question that points at a picture or file it came with ("this image",
// "the attached PDF"), not at anything of PeerSky's.
const POINTS_AT_FILE = /\b(?:this|that|these|those|attached|the\s+attached)\s+(?:attached\s+)?(?:images?|pictures?|photos?|pics?|screenshots?|pdfs?|files?|documents?|docs?|attachments?|scans?)\b/i

// Two words for one name, written apart or together. The joined name is
// added beside the words, so "link my phone" still matches "link" and "phone".
const ALIASES = [
  [/\bp2p[\s-]*markdown\b/g, 'p2pmd'],
  [/\bpeer[\s-]+chat\b/g, 'peerchat'],
  // PeerSky's peer-to-peer chat is PeerChat.
  [/\bp2p[\s-]+chats?\b/g, 'peerchat'],
  // Burn, the phone's button that closes every tab and clears history:
  // "burn my tabs", not a burn on a hand.
  [/\bburn(?:s|ed|ing)?\s+(?:(?:my|the|all|every|your)\s+)?(?:tabs?|history|data|everything|cache)\b|\b(?:burn|fire)\s+button\b/g, 'burntabs'],
  [/\bpeer[\s-]+tunes\b/g, 'peertunes'],
  [/\bpeer[\s-]+pad\b/g, 'peerpad'],
  [/\bhyper[\s-]+drives?\b/g, 'hyperdrive'],
  [/\bai[\s-]*mesh\b/g, 'aimesh'],
  [/\bai[\s-]*chat\b/g, 'aichat'],
  [/\bbit[\s-]+torrent\b/g, 'bittorrent'],
  [/\bpeer[\s-]to[\s-]peer\b/g, 'p2p'],
  [/\bweb[\s-]+3\b/g, 'web3'],
  [/\bback(?:ing|ed|s)?[\s-]+up\b/g, 'backup'],
  [/\b(?:no|without(?: an?)?)[\s-]+(?:internet|connection|network)\b/g, 'offline'],
  [/\blink(?:ing|ed|s)?[\s-]+(?:a |an |my |your |the |another |new )?(?:device|phone|computer|desktop|laptop)s?\b/g, 'linkdevice']
]

const STOP = new Set(('a about above after again all also am an and any are as at be because been before being below ' +
  'between both but by can could did do does doing done down during each few for from further had has have having he ' +
  'her here hers him his how i if in into is it its itself just let lets me more most my myself no nor not now of off on ' +
  'once only or other our ours out over own please same she should so some such tell than that the their them then there ' +
  'these they this those through to too under until up very was we were what whats when where which while who whom why ' +
  'will with would you your yours yourself thing things something anything way ways want need know like get got use used ' +
  'using explain show give help really maybe http https www com org html md ' +
  'hi hello hey thanks thank thx ok okay yes yeah cool great nice bye').split(' '))

// Endings off, so "slides", "sliding" and "slide" meet as "slid".
export function stem (word) {
  let w = word
  if (w.length <= 3 || /\d/.test(w)) return w
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y'
  if (w.endsWith('ing') && w.length > 5) w = w.slice(0, -3)
  else if (w.endsWith('ed') && w.length > 4) w = w.slice(0, -2)
  else if (/(?:sh|ch|x|z|ss)es$/.test(w)) w = w.slice(0, -2)
  else if (w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) w = w.slice(0, -1)
  if (/([^aeiouls])\1$/.test(w)) w = w.slice(0, -1)
  if (w.endsWith('e') && w.length > 4) w = w.slice(0, -1)
  return w
}

// The words for the asks people make most, in the languages PeerSky
// speaks, as the English word the help uses: "¿Cómo creo un grupo en
// PeerChat?" finds the steps for making a room. A word in a script written
// with spaces must be a whole word; one in Chinese, Japanese, Thai or Hindi
// is found inside the text.
const ASK_WORDS = Object.freeze({
  group: ['grupo', 'groupe', 'gruppe', 'gruppo', 'groep', 'grupa', 'grup', 'kelompok', 'группа', 'группу', 'група', 'групу', 'グループ', '群组', '群組', '그룹', 'समूह', 'ग्रुप', 'गट', 'مجموعة', 'گروه', 'گروپ', 'nhóm', 'กลุ่ม', 'sala', 'salle', 'raum', 'stanza', 'kamer', 'pokój', 'комнату', 'комната', 'кімнату', 'ルーム', '房间', '房間', '방을'],
  create: ['crear', 'creo', 'criar', 'crio', 'créer', 'crée', 'erstellen', 'erstelle', 'creare', 'maken', 'aanmaken', 'utworzyć', 'stworzyć', 'создать', 'создаю', 'створити', '作る', '作成', '创建', '建立', '만들', 'बनाएं', 'बनाऊं', 'बनाते', 'बनाना', 'तयार', 'إنشاء', 'أنشئ', 'ساخت', 'بسازم', 'بنائیں', 'tạo', 'oluştur', 'buat', 'membuat', 'สร้าง'],
  invite: ['invitar', 'convidar', 'inviter', 'einladen', 'invitare', 'uitnodigen', 'zaprosić', 'пригласить', 'запросити', '招待', '邀请', '邀請', '초대', 'आमंत्रित', 'बुलाएं', 'دعوة', 'دعوت', 'mời', 'davet', 'undang', 'เชิญ'],
  join: ['unirse', 'unirme', 'entrar', 'rejoindre', 'beitreten', 'unirsi', 'deelnemen', 'dołączyć', 'присоединиться', 'приєднатися', '参加', '加入', '참여', '참가', 'जुड़ें', 'शामिल', 'انضمام', 'پیوستن', 'tham gia', 'katıl', 'gabung', 'เข้าร่วม'],
  leave: ['salir', 'sair', 'quitter', 'verlassen', 'uscire', 'verlaten', 'opuścić', 'покинуть', 'выйти', 'вийти', '退出', '离开', '나가', 'छोड़', 'مغادرة', 'ترک', 'rời', 'ayrıl', 'keluar', 'ออกจาก'],
  share: ['compartir', 'compartilhar', 'partager', 'teilen', 'condividere', 'delen', 'udostępnić', 'поделиться', 'поділитися', '共有', '分享', '공유', 'शेयर', 'साझा', 'مشاركة', 'اشتراک', 'chia sẻ', 'paylaş', 'bagikan', 'แชร์'],
  message: ['mensaje', 'mensagem', 'nachricht', 'messaggio', 'bericht', 'wiadomość', 'сообщение', 'повідомлення', 'メッセージ', '消息', '私信', '메시지', 'संदेश', 'رسالة', 'پیام', 'tin nhắn', 'mesaj', 'pesan', 'ข้อความ'],
  block: ['bloquear', 'bloquer', 'blockieren', 'bloccare', 'blokkeren', 'zablokować', 'заблокировать', 'заблокувати', 'ブロック', '屏蔽', '拉黑', '차단', 'ब्लॉक', 'حظر', 'مسدود', 'chặn', 'engelle', 'blokir', 'บล็อก'],
  note: ['nota', 'notiz', 'notitie', 'notatka', 'заметка', 'заметку', 'нотатку', 'ノート', 'メモ', '笔记', '筆記', '노트', '메모', 'नोट', 'ملاحظة', 'یادداشت', 'ghi chú', 'catatan', 'โน้ต'],
  model: ['modelo', 'modèle', 'modell', 'modello', 'модель', 'モデル', '模型', '모델', 'मॉडल', 'نموذج', 'مدل', 'mô hình'],
  download: ['descargar', 'baixar', 'télécharger', 'herunterladen', 'scaricare', 'downloaden', 'pobrać', 'скачать', 'завантажити', 'ダウンロード', '下载', '下載', '다운로드', 'डाउनलोड', 'تنزيل', 'دانلود', 'tải', 'indir', 'unduh', 'ดาวน์โหลด'],
  file: ['archivo', 'arquivo', 'fichier', 'datei', 'bestand', 'plik', 'файл', 'ファイル', '文件', '檔案', '파일', 'फ़ाइल', 'फाइल', 'ملف', 'فایل', 'tệp', 'dosya', 'berkas', 'ไฟล์'],
  song: ['canción', 'música', 'chanson', 'musique', 'lied', 'musik', 'canzone', 'musica', 'muziek', 'piosenka', 'muzyka', 'песня', 'музыку', 'музыка', 'пісню', 'музику', '曲', '音楽', '音乐', '歌曲', '노래', '음악', 'गाना', 'गाने', 'संगीत', 'أغنية', 'موسيقى', 'آهنگ', 'موسیقی', 'bài hát', 'nhạc', 'şarkı', 'müzik', 'lagu', 'เพลง']
})
const ASK_WORD_LIST = Object.entries(ASK_WORDS).flatMap(([english, list]) => list.map((word) => [word, english, /^[\p{Script=Latin}\p{Script=Cyrillic} ]+$/u.test(word)]))

// The English words of the asks a text makes in another language.
function askWords (lower) {
  const spaced = ` ${lower.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')} `
  const out = []
  for (const [word, english, whole] of ASK_WORD_LIST) {
    if (whole ? spaced.includes(` ${word} `) : lower.includes(word)) out.push(english)
  }
  return out
}

// The words of a text that count, endings off. A name written into another
// script's words with no space ("PeerChatでグループ") stays a word of its own.
export function terms (text) {
  let lower = String(text || '').toLowerCase()
    .replace(/([a-z0-9])(?=(?!\p{Script=Latin})\p{L})/gu, '$1 ')
    .replace(/((?!\p{Script=Latin})\p{L})(?=[a-z0-9])/gu, '$1 ')
  const extra = askWords(lower.normalize('NFC'))
  for (const [pattern, name] of ALIASES) {
    const found = lower.match(pattern)
    if (found) for (let i = 0; i < found.length; i++) extra.push(name)
  }
  if (extra.length) lower += ' ' + extra.join(' ')
  const out = []
  for (const word of lower.split(/[^\p{L}\p{N}]+/u)) {
    if (word.length < 2 || STOP.has(word)) continue
    out.push(stem(word))
  }
  return out
}

// A heading without its markdown, numbering or emoji.
function cleanHeading (text) {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_]/g, '')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/^\d+[.)]\s*/, '')
    .trim()
}

function matchesHeading (heading, list = []) {
  const h = heading.toLowerCase()
  return list.some((entry) => {
    const e = entry.toLowerCase()
    return h === e || (h.startsWith(e) && !/[\p{L}\p{N}]/u.test(h[e.length]))
  })
}

// A line a model can read: no pictures, badges or HTML, links as text with
// their address when it is a web address. Inline code stays as it is.
function cleanLine (line) {
  // Odd parts are inline code.
  return line.split(/(`[^`]*`)/).map((part, i) => i % 2 ? part : cleanProse(part)).join('')
}

function cleanProse (text) {
  return text
    .replace(/<!--.*?(?:-->|$)/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi, '')
    .replace(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, url) => label ? `${label} (${url})` : '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^(\s*[-*]\s+)\[[ xX]\]\s+/, '$1')
}

// A long doc's index (scripts/docs-index.mjs): a list of its headings, with
// no answer in it, so it is left out.
const DOC_INDEX = 'Contents'

// The sections of one markdown doc: { path: [title, headings...], text }.
// A # inside a code block is not a heading. Diagrams (mermaid) are left out.
export function splitSections (markdown, source = {}) {
  const sections = []
  const stack = [] // { level, heading }
  let lines = []
  let skipBelow = 0 // a skipped section's level, while inside it
  let skipThis = false
  let fence = null

  const flush = () => {
    const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
    lines = []
    if (skipThis || skipBelow || !text) return
    const headings = stack.filter((s) => s.level > 1).map((s) => s.heading)
    const label = [source.title || stack[0]?.heading || '', ...headings].filter(Boolean)
    sections.push({ path: label, text })
  }

  for (const line of String(markdown).split(/\r?\n/)) {
    const marker = line.match(/^\s*(`{3,}|~{3,})(.*)$/)
    if (fence) {
      if (!fence.drop) lines.push(line)
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) fence = null
      continue
    }
    if (marker) {
      fence = { char: marker[1][0], length: marker[1].length, drop: /^\s*mermaid\b/i.test(marker[2]) }
      if (!fence.drop) lines.push(line)
      continue
    }
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (!heading) {
      lines.push(cleanLine(line))
      continue
    }
    flush()
    const level = heading[1].length
    const text = cleanHeading(heading[2])
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
    stack.push({ level, heading: text })
    if (skipBelow && level <= skipBelow) skipBelow = 0
    if (!skipBelow && (matchesHeading(text, source.skip) || (level === 2 && text === DOC_INDEX))) skipBelow = level
    skipThis = matchesHeading(text, source.skipOwn)
  }
  flush()
  return sections
}

// Pieces of at most max characters, cut between paragraphs, then between
// lines. A code block is one paragraph.
export function chunk (text, max = SECTION_CHARS) {
  const paragraphs = []
  let current = []
  let inFence = false
  for (const line of text.split('\n')) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) inFence = !inFence
    if (!inFence && !line.trim()) {
      if (current.length) paragraphs.push(current.join('\n'))
      current = []
    } else {
      current.push(line)
    }
  }
  if (current.length) paragraphs.push(current.join('\n'))

  const pieces = []
  let piece = ''
  const add = (part) => {
    if (piece && piece.length + 2 + part.length > max) {
      pieces.push(piece)
      piece = ''
    }
    piece = piece ? piece + '\n\n' + part : part
  }
  for (const paragraph of paragraphs) {
    if (paragraph.length <= max) {
      add(paragraph)
      continue
    }
    for (const line of paragraph.split('\n')) {
      for (let i = 0; i < line.length || i === 0; i += max) {
        const part = line.slice(i, i + max)
        if (piece && piece.length + 1 + part.length > max) {
          pieces.push(piece)
          piece = ''
        }
        piece = piece ? piece + '\n' + part : part
      }
    }
  }
  if (piece) pieces.push(piece)
  return pieces
}

// The index: every section with its words counted, and how many sections
// have each word.
export function buildIndex (docs) {
  const sections = []
  let chars = 0
  for (const { source, markdown } of docs) {
    for (const section of splitSections(markdown, source)) {
      for (const text of chunk(section.text)) {
        if (!text || chars + text.length > MAX_INDEX_CHARS) continue
        chars += text.length
        const counts = new Map()
        let length = 0
        const count = (words, weight) => {
          for (const word of words) {
            counts.set(word, (counts.get(word) || 0) + weight)
            length += weight
          }
        }
        const head = terms(section.path.join(' ') + ' ' + (source.tags || ''))
        count(head, HEADING_WEIGHT)
        count(terms(text), 1)
        sections.push({
          label: section.path.join(' > '),
          file: source.file,
          text,
          counts,
          length,
          // What it is about: the words of its headings and its doc's tags.
          heads: new Set(head),
          // The help's steps are about the app their heading names.
          apps: new Set(terms(source.steps ? section.path.slice(1).join(' ') : source.tags || '').filter((w) => APPS.has(w))),
          intro: section.path.length === 1,
          steps: source.steps === true
        })
      }
    }
  }
  const df = new Map()
  for (const section of sections) {
    for (const word of section.counts.keys()) df.set(word, (df.get(word) || 0) + 1)
  }
  const average = sections.reduce((sum, s) => sum + s.length, 0) / (sections.length || 1)
  return { sections, df, average }
}

// How rare a word is in the docs. One they never use is the rarest.
function idf (index, word) {
  const n = index.df.get(word) || 0
  const total = index.sections.length
  return Math.log(1 + (total - n + 0.5) / (n + 0.5))
}

// BM25 of one section for some words, how many of them it has, and their
// weight (idf) together.
function score (index, section, words) {
  let sum = 0
  let matched = 0
  let weight = 0
  for (const word of words) {
    const tf = section.counts.get(word)
    if (!tf) continue
    matched++
    const rare = idf(index, word)
    weight += rare
    sum += rare * tf * (K1 + 1) / (tf + K1 * (1 - B + B * section.length / index.average))
  }
  return { sum, matched, weight }
}

/**
 * The sections that answer a question about PeerSky, best first, or none
 * when the question is not about PeerSky. `context` is the person's message
 * before this one: a name in it ("PeerChat") counts for a follow-up that
 * names nothing ("how do I leave it?"), but only to rank sections the
 * question's own words already match.
 */
export function searchHelp (index, question, { context = '', maxBytes = MAX_DOCS_BYTES, files = false } = {}) {
  if (!index?.sections?.length || maxBytes < MIN_DOCS_BYTES) return []
  const own = [...new Set(terms(String(question || '').slice(0, MAX_QUESTION_CHARS)))].slice(0, MAX_QUESTION_TERMS)
  if (!own.length) return []
  const named = own.some((w) => NAMES.has(w))
  // A question about the person that names nothing of PeerSky's is theirs:
  // "what's my cat's name?" matched "draw a cat" in AI Chat's docs, and AI
  // Chat then left out the memory that answers it.
  if (!named && asksAboutSelf(question)) return []
  // So is one about its own picture or file: "describe this image" matched
  // the Local AI steps ("describe a new note"), and docs sent with a picture
  // led a model away from the picture.
  if (!named && (files || POINTS_AT_FILE.test(String(question || '')))) return []
  const carried = named || !context
    ? []
    : [...new Set(terms(String(context).slice(0, MAX_QUESTION_CHARS)))].filter((w) => NAMES.has(w))

  const apps = [...own, ...carried].filter((w) => APPS.has(w))
  let scored = []
  for (const section of index.sections) {
    const mine = score(index, section, own)
    if (!mine.matched) continue
    let total = mine.sum + (carried.length ? score(index, section, carried).sum : 0)
    if (apps.some((w) => section.apps.has(w))) total *= APP_BOOST
    if (section.intro) total *= INTRO_BOOST
    if (section.steps) total *= STEPS_BOOST
    scored.push({ section, own: mine.sum, matched: mine.matched, weight: mine.weight, total })
  }
  if (!scored.length) return []
  // A question that names an app is answered from that app's own help and
  // docs: "how do I make a group in PeerChat?" once got the steps for a tab
  // group. The help's steps count more, so they come first.
  const ofApp = apps.length ? scored.filter((s) => apps.some((w) => s.section.apps.has(w))) : []
  if (ofApp.length) {
    // Its words, past the app's name, match none of them: the app's first
    // steps go, in their order.
    const words = own.filter((w) => !NAMES.has(w))
    if (!ofApp.some((s) => words.some((w) => s.section.counts.has(w)))) {
      const steps = ofApp.filter((s) => s.section.steps)
      return fit((steps.length ? steps : ofApp).sort((a, b) => index.sections.indexOf(a.section) - index.sections.indexOf(b.section)), maxBytes, MAX_APP_PICKS)
    }
    scored = ofApp
  }
  scored.sort((a, b) => b.total - a.total)
  const best = scored[0]
  const asked = own.reduce((sum, w) => sum + idf(index, w), 0)
  const enough = carried.length ? SCORE_FOLLOW_UP : SCORE_UNNAMED
  const about = named
    ? scored.some((s) => s.own >= SCORE_NAMED)
    : scored.some((s) => s.own >= enough && s.matched >= Math.min(2, own.length) && s.weight >= asked * COVERAGE &&
      (carried.length > 0 || s.section.steps || own.reduce((sum, w) => sum + (s.section.heads.has(w) ? idf(index, w) : 0), 0) >= asked * HEADING_SHARE))
  if (!about) return []

  // Best first, while they score at least half the best one; the help's
  // steps for an app, at least STEPS_CUTOFF of it.
  return fit(scored.filter((s) => s.total >= best.total * (ofApp.length && s.section.steps ? STEPS_CUTOFF : RELATIVE_CUTOFF)), maxBytes, MAX_PICKS)
}

// Sections in the order given, each with its place in the docs, two bytes
// apart, while they fit: at most max of them. The first always goes, cut
// down to what fits.
function fit (list, maxBytes, max) {
  const picks = []
  let used = 0
  for (const s of list) {
    if (picks.length >= max) break
    let text = s.section.label ? `${heading(s.section.label)}\n${s.section.text}` : s.section.text
    const bytes = Buffer.byteLength(text) + (picks.length ? 2 : 0)
    if (used + bytes > maxBytes) {
      if (picks.length) continue
      text = cutToBytes(text, maxBytes)
    }
    picks.push({ label: s.section.label, file: s.section.file, score: s.total, text })
    used += Buffer.byteLength(text) + (picks.length > 1 ? 2 : 0)
  }
  return picks
}

// The start of a text that takes at most max bytes, ending at a line's end.
function cutToBytes (text, max) {
  let cut = Buffer.from(text).subarray(0, max).toString('utf8')
  // A character cut in two decodes as U+FFFD: drop it.
  cut = cut.replace(/\uFFFD$/, '')
  const line = cut.lastIndexOf('\n')
  return line > 0 ? cut.slice(0, line) : cut
}

// Reads at most MAX_FILE_BYTES of a regular file, or null.
async function readCapped (file) {
  let handle
  try {
    handle = await fs.open(file, 'r')
    const info = await handle.stat()
    if (!info.isFile()) return null
    const size = Math.min(info.size, MAX_FILE_BYTES)
    const buffer = Buffer.alloc(size)
    const { bytesRead } = await handle.read(buffer, 0, size, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

const loaded = new Map()

// The index of the docs under root, read once. Docs that are missing are left
// out, and with none the index is empty: AI Chat then works as before.
export function loadHelpIndex (root = APP_ROOT) {
  if (!loaded.has(root)) {
    loaded.set(root, (async () => {
      const docs = []
      for (const source of HELP_SOURCES) {
        const markdown = await readCapped(path.join(root, source.file))
        if (markdown) docs.push({ source, markdown })
      }
      return buildIndex(docs)
    })().catch(() => buildIndex([])))
  }
  return loaded.get(root)
}

// Whether the person's last message carries a picture (any part not text).
function withPictures (messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m?.role !== 'user') continue
    return Array.isArray(m.content) && m.content.some((part) => part && typeof part === 'object' && part.type !== 'text')
  }
  return false
}

function textOf (content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter((part) => part && part.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n')
}

// Tokens a request takes, roughly: four bytes a token, a few more for each
// message, and a picture as much as a page of text.
export function estimateTokens (messages) {
  let tokens = 0
  for (const m of messages) {
    tokens += 4 + Math.ceil(Buffer.byteLength(textOf(m?.content)) / 4)
    if (Array.isArray(m?.content)) tokens += 1024 * m.content.filter((part) => part && part.type !== 'text').length
  }
  return tokens
}

/**
 * AI Chat's messages with what PeerSky adds for it: the ask for short
 * answers, and for a question about PeerSky the docs sections that match it.
 * The docs fit in what the context leaves after the conversation and room
 * for the answer, so they never push the conversation out. The messages
 * passed in are not changed.
 */
export async function withPeerskyHelp (messages, { contextTokens = 8192, answerTokens = 2048, root = APP_ROOT, docs = true } = {}) {
  if (!Array.isArray(messages) || !messages.length) return messages
  const users = []
  for (let i = messages.length - 1; i >= 0 && users.length < 2; i--) {
    if (messages[i]?.role === 'user') users.push(textOf(messages[i].content))
  }

  let extra = SHORT_ANSWERS
  // An ask to draw a picture or make a song is never about PeerSky, though
  // its words may match the docs ("draw" in PeerPad's): no docs go with it.
  // docs: false leaves them out (AI Chat's question that memory answers).
  if (docs !== false && users[0]?.trim() && !askedToMake(users[0])) {
    // Room for the answer, then what is left of the context, in bytes.
    const answer = Math.min(Math.max(Number(answerTokens) || 2048, 256), contextTokens / 2)
    const free = (contextTokens - answer - estimateTokens(messages)) * 4 - Buffer.byteLength(extra + DOCS_INTRO) - 8
    const maxBytes = Math.min(MAX_DOCS_BYTES, free)
    if (maxBytes >= MIN_DOCS_BYTES) {
      const picks = searchHelp(await loadHelpIndex(root), users[0], { context: users[1] || '', maxBytes, files: withPictures(messages) })
      if (picks.length) extra += '\n\n' + DOCS_INTRO + '\n\n' + picks.map((p) => p.text).join('\n\n')
    }
  }

  // Added to the system message the page sent: some models take one system
  // message only, at the start.
  const [first, ...rest] = messages
  if (first?.role === 'system' && typeof first.content === 'string') {
    return [{ ...first, content: first.content ? first.content + '\n\n' + extra : extra }, ...rest]
  }
  if (first?.role === 'system' && Array.isArray(first.content)) {
    return [{ ...first, content: [...first.content, { type: 'text', text: extra }] }, ...rest]
  }
  return [{ role: 'system', content: extra }, ...messages]
}

/**
 * Whether the person's last message asks about PeerSky: its help and docs
 * have sections that answer it, as withPeerskyHelp would add them. AI Chat
 * answers such a question from them alone, without a web search: pages
 * about other projects by the same name only lead a model away from them.
 * One that asks in so many words to search the web is searched.
 */
export async function asksAboutPeersky (messages, { root = APP_ROOT } = {}) {
  if (!Array.isArray(messages)) return false
  const users = []
  for (let i = messages.length - 1; i >= 0 && users.length < 2; i--) {
    if (messages[i]?.role === 'user') users.push(textOf(messages[i].content))
  }
  if (!users[0]?.trim() || askedToMake(users[0]) || askedToSearch(users[0])) return false
  return searchHelp(await loadHelpIndex(root), users[0], { context: users[1] || '', files: withPictures(messages) }).length > 0
}

// node --import <this file> src/llm/mesh-worker.js runs the real worker on
// the fake SDK in node.mjs (test/llm/mesh-worker.test.js).
import module from 'node:module'
import { resolve } from './hooks.mjs'

if (module.registerHooks) module.registerHooks({ resolve })
else module.register('./hooks.mjs', import.meta.url)

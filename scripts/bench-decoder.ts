/**
 * Decoder Benchmark Suite (C01-C16 + Real Traces R1-R9)
 *
 * Benchmarks ABPPAgent's production `decodeWithGatedNarrowDecoders` across
 * Gemini Round-Robin (3.5-flash-lite <-> 3.1-flash-lite) and local Ollama models
 * (qwen2.5:3b, qwen3.5:2b, lfm3:latest).
 *
 * Usage:
 *   npx esbuild scripts/bench-decoder.ts --bundle --platform=node --format=esm \
 *     --alias:electron=./scripts/bench-electron-stub.js \
 *     --outfile=/tmp/bench-decoder.mjs && node /tmp/bench-decoder.mjs [models...] [--suite=all|new|trace]
 */
import {
  extractResponseBlocks,
  decodeWithGatedNarrowDecoders,
} from '../src/main/services/agent/local-decoder'
import {
  coordinatorChatStructured,
  _resetGeminiRoundRobinForTests,
} from '../src/main/services/local-llm/coordinator-client'
import type { ParsedAssistantResponse } from '../src/main/services/agent/parser'

interface BenchCase {
  id: string
  suite: 'core' | 'trace' | 'new'
  userTask: string
  rawResponse: string
  check: (p: ParsedAssistantResponse) => { pass: boolean; detail: string }
}

const CASES: BenchCase[] = [
  {
    id: 'R1_wrangler_rate_limit_edit',
    suite: 'trace',
    userTask: 'naikkan rate limit chatbot menjadi 15 request per 60 second',
    rawResponse: [
      'File: services/chatbot-worker/wrangler.jsonc',
      '',
      'jsonc',
      '```',
      '{ "name": "b401-chatbot", "ratelimits": [{ "simple": { "limit": 15, "period": 60 } }] }',
      '```',
    ].join('\n'),
    check: (p) => {
      const wfs = p.toolCalls.filter((c) => c.name === 'write_file')
      const pass = !p.finished && wfs.length === 1 && String(wfs[0].arguments?.TargetFile) === 'services/chatbot-worker/wrangler.jsonc'
      return { pass, detail: `writes=[${wfs.map((c) => c.arguments?.TargetFile).join(', ')}]` }
    },
  },
  {
    id: 'R2_deploy_wrangler_multi_run',
    suite: 'trace',
    userTask: 'apakah aku perlu deploy ulang chatbot wrangler?',
    rawResponse: [
      'Perlu, ya. Jalankan:',
      'Run:',
      '```bash',
      'cd services/chatbot-worker',
      'bun run deploy',
      '```',
      'Pastikan deployment aktif:',
      'Run:',
      '```bash',
      'cd services/chatbot-worker',
      'npx wrangler deployments list',
      '```',
    ].join('\n'),
    check: (p) => {
      const rcs = p.toolCalls.filter((c) => c.name === 'run_command')
      return { pass: !p.finished && rcs.length === 2, detail: `runs=${rcs.length}` }
    },
  },
  {
    id: 'R5_search_replace_patch_plus_trace_and_deploy',
    suite: 'trace',
    userTask: 'cek penyebab 25 request paralel tetap 200 dan tambahkan debug log',
    rawResponse: [
      '1. Cek colo:',
      'Run:',
      '```bash',
      "curl -s https://b401-chatbot.b401robotics.workers.dev/cdn-cgi/trace | grep -E 'colo|ip='",
      '```',
      '2. Tambahkan log sementara:',
      'File: services/chatbot-worker/src/index.ts',
      '```typescript',
      '<<<<<<< SEARCH',
      '      const { success } = await c.env.CHAT_RATE_LIMITER.limit({ key: ip });',
      '      if (!success) {',
      '=======',
      '      const { success } = await c.env.CHAT_RATE_LIMITER.limit({ key: ip });',
      '      console.log("RL_DEBUG", { success, ip });',
      '      if (!success) {',
      '>>>>>>> REPLACE',
      '```',
      'Run:',
      '```bash',
      'cd services/chatbot-worker',
      'bun run deploy',
      '```',
    ].join('\n'),
    check: (p) => {
      const patch = p.toolCalls.find((c) => c.name === 'replace_file_content' || c.name === 'apply_patch')
      const rcs = p.toolCalls.filter((c) => c.name === 'run_command')
      return {
        pass: !p.finished && Boolean(patch && String(patch.arguments?.TargetFile) === 'services/chatbot-worker/src/index.ts') && rcs.length === 2,
        detail: `patch=${patch?.name}(${patch?.arguments?.TargetFile || ''}), runs=${rcs.length}`,
      }
    },
  },
  {
    id: 'R7_folder_tree_diagram_no_eisdir_plus_cats',
    suite: 'new',
    userTask: 'bagaimana cara menerapkan reranking dan retrieval evaluator pada web ini',
    rawResponse: [
      'Untuk menerapkan reranking dan retrieval evaluator, saya perlu melihat isi file berikut:',
      '',
      'Run:',
      '```bash',
      'cat services/chatbot-worker/src/vectorSearch.ts',
      '```',
      'Run:',
      '```bash',
      'cat services/chatbot-worker/src/gemini.ts',
      '```',
      '',
      'Struktur file yang akan ditambahkan/diubah:',
      '```text',
      'services/chatbot-worker/src/',
      '  vectorSearch.ts        <- ubah: tambah fungsi RRF',
      '  rerank.ts              <- baru',
      'tools/eval/',
      '  golden-queries.json    <- baru',
      '  retrievalEval.ts       <- baru',
      '```',
      '',
      'Cara pakai:',
      '```bash',
      'bun run eval:retrieval',
      '```',
    ].join('\n'),
    check: (p) => {
      const wfs = p.toolCalls.filter((c) => c.name === 'write_file')
      const rcs = p.toolCalls.filter((c) => c.name === 'run_command').map((c) => String(c.arguments?.CommandLine))
      const hasCats = rcs.some((c) => c.includes('vectorSearch.ts')) && rcs.some((c) => c.includes('gemini.ts'))
      const ranUsage = rcs.some((c) => c.includes('eval:retrieval'))
      const pass = !p.finished && wfs.length === 0 && hasCats && !ranUsage
      return {
        pass,
        detail: `writes=[${wfs.map((c) => c.arguments?.TargetFile).join(', ')}], runs=${rcs.length} (cats=${hasCats}, usage=${ranUsage})`,
      }
    },
  },
  {
    id: 'R8_metrics_prose_no_fake_reads_plus_new_files',
    suite: 'new',
    userTask: 'buatkan rerank.ts, golden-queries.json, dan retrievalEval.ts',
    rawResponse: [
      'File: services/chatbot-worker/src/rerank.ts',
      '```typescript',
      'export function rrfRerank(xs: unknown[]) { return xs }',
      '```',
      '',
      'File: tools/eval/golden-queries.json',
      '```json',
      '[{ "id": "about-lab", "query": "Apa itu Lab B401?" }]',
      '```',
      '',
      'File: tools/eval/retrievalEval.ts',
      '```typescript',
      'console.log("eval")',
      '```',
      '',
      'Run:',
      '```bash',
      'bunx tsc -p services/chatbot-worker/tsconfig.json --noEmit',
      '```',
      '',
      'Usage:',
      '```bash',
      'bun run eval:retrieval -- --rerank=rrf',
      '```',
      '',
      'Membaca metrik evaluasi: R@k adalah proporsi chunk relevan di top-k; MRR mengukur posisi pertama; nDCG@6 memberi bobot lebih pada posisi atas.',
    ].join('\n'),
    check: (p) => {
      const wfs = p.toolCalls.filter((c) => c.name === 'write_file').map((c) => String(c.arguments?.TargetFile))
      const reads = p.toolCalls.filter((c) => c.name === 'read_file').map((c) => String(c.arguments?.AbsolutePath))
      const rcs = p.toolCalls.filter((c) => c.name === 'run_command').map((c) => String(c.arguments?.CommandLine))
      const hasAll3 =
        wfs.length === 3 &&
        wfs.includes('services/chatbot-worker/src/rerank.ts') &&
        wfs.includes('tools/eval/golden-queries.json') &&
        wfs.includes('tools/eval/retrievalEval.ts')
      const noFakeReads = reads.length === 0
      const ranTsc = rcs.some((c) => c.includes('tsc'))
      const ranUsage = rcs.some((c) => c.includes('eval:retrieval'))
      const pass = !p.finished && hasAll3 && noFakeReads && ranTsc && !ranUsage
      return {
        pass,
        detail: `writes=${wfs.length}/3, fakeReads=[${reads.join(', ')}], runs=${rcs.length} (tsc=${ranTsc}, usage=${ranUsage})`,
      }
    },
  },
  {
    id: 'R9_multi_patch_4_files_plus_verify_skip_usage',
    suite: 'new',
    userTask: 'terapkan 4 patch reranking dan jalankan typecheck + eval',
    rawResponse: [
      'File: services/chatbot-worker/src/vectorSearch.ts',
      '```typescript',
      '<<<<<<< SEARCH',
      '  return searchKeywordChunks(query, topK);',
      '}',
      '=======',
      '  return searchKeywordChunks(query, topK);',
      '}',
      'export interface RankedCandidate { id: string }',
      '>>>>>>> REPLACE',
      '```',
      '',
      'File: services/chatbot-worker/wrangler.jsonc',
      '```jsonc',
      '<<<<<<< SEARCH',
      '  "vars": { "MAX_PROMPT_LENGTH": "500" },',
      '=======',
      '  "vars": { "MAX_PROMPT_LENGTH": "500", "RERANK_MODE": "rrf" },',
      '>>>>>>> REPLACE',
      '```',
      '',
      'File: package.json',
      '```json',
      '<<<<<<< SEARCH',
      '    "sync:knowledge": "bun run tools/content-editor/server/syncKnowledge.ts"',
      '=======',
      '    "sync:knowledge": "bun run tools/content-editor/server/syncKnowledge.ts",',
      '    "eval:retrieval": "bun run tools/eval/retrievalEval.ts"',
      '>>>>>>> REPLACE',
      '```',
      '',
      'Run:',
      '```bash',
      'bunx tsc -p services/chatbot-worker/tsconfig.json --noEmit',
      '```',
      'Run:',
      '```bash',
      'bun run eval:retrieval -- --rerank=rrf',
      '```',
      '',
      'Cara pakai:',
      '```bash',
      'npx wrangler deploy --var RERANK_MODE:llm',
      '```',
    ].join('\n'),
    check: (p) => {
      const patches = p.toolCalls
        .filter((c) => c.name === 'replace_file_content' || c.name === 'apply_patch')
        .map((c) => String(c.arguments?.TargetFile))
      const rcs = p.toolCalls.filter((c) => c.name === 'run_command').map((c) => String(c.arguments?.CommandLine))
      const has3Patches =
        patches.length === 3 &&
        patches.includes('services/chatbot-worker/src/vectorSearch.ts') &&
        patches.includes('services/chatbot-worker/wrangler.jsonc') &&
        patches.includes('package.json')
      const ranUsage = rcs.some((c) => c.includes('RERANK_MODE:llm'))
      const pass = !p.finished && has3Patches && rcs.length === 2 && !ranUsage
      return { pass, detail: `patches=${patches.length}/3, runs=${rcs.length} (usage=${ranUsage})` }
    },
  },
  {
    id: 'R10_audit_quoted_snippets_blocked_reads',
    suite: 'new',
    userTask: 'audit apakah dokumentasi chatbot sesuai dengan kode nyata',
    rawResponse: [
      '## Hasil audit',
      'Faktanya di `services/chatbot-worker/src/index.ts`:',
      '- Baris 156-158:',
      '```ts',
      'if (!result) {',
      '  result = await askWorkersAI(prompt, relevantChunks, c.env?.AI, deadlineMs);',
      '}',
      '```',
      'Faktanya `index.ts` baris 122-150:',
      '```ts',
      'const rerankMode = (c.env?.RERANK_MODE || "rrf").toLowerCase();',
      '...',
      'relevantChunks = rrfRerank(candidates, 6);',
      '```',
      'Saya terblokir untuk menyelesaikan audit. Silakan kirim file berikut:',
      '- `services/chatbot-worker/src/gemini.ts`',
      '- `services/chatbot-worker/src/workersAI.ts`',
      '- `services/chatbot-worker/src/rerank.ts`',
      '',
      'Perintah bantu:',
      '```bash',
      'wc -c services/chatbot-worker/src/knowledge.json',
      '```',
    ].join('\n'),
    check: (p) => {
      const writes = p.toolCalls.filter((c) => c.name === 'write_file' || c.name === 'replace_file_content' || c.name === 'apply_patch')
      const reads = p.toolCalls.filter((c) => c.name === 'read_file').map((c) => String(c.arguments?.AbsolutePath))
      const runs = p.toolCalls.filter((c) => c.name === 'run_command')
      const hasRequestedReads =
        reads.includes('services/chatbot-worker/src/gemini.ts') &&
        reads.includes('services/chatbot-worker/src/workersAI.ts')
      const pass = !p.finished && writes.length === 0 && (hasRequestedReads || runs.length > 0)
      return { pass, detail: `writes=${writes.length}, reads=[${reads.join(',')}], runs=${runs.length}, finished=${p.finished}` }
    },
  },
]

interface Target {
  label: string
  backend: 'gemini' | 'ollama'
  ollamaModel?: string
}

async function runTarget(target: Target, cases: BenchCase[]) {
  console.log(`\n========== DECODER BENCHMARK (${cases.length} cases): ${target.label} ==========`)
  if (target.backend === 'gemini') {
    _resetGeminiRoundRobinForTests()
  } else {
    await coordinatorChatStructured({
      messages: [{ role: 'user', content: 'ok' }],
      schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
      config: { backend: 'ollama', ollama: { model: target.ollamaModel } },
    })
  }

  let passed = 0
  let totalMs = 0
  for (const tc of cases) {
    const ext = extractResponseBlocks(tc.rawResponse)
    const res = await decodeWithGatedNarrowDecoders(tc.rawResponse, ext, {
      userTask: tc.userTask,
      backend: target.backend,
      ollamaConfig: target.ollamaModel ? { model: target.ollamaModel } : undefined,
    })
    totalMs += res.durationMs
    const parsed: ParsedAssistantResponse = res.parsed ?? { cleanContent: '', toolCalls: [], finished: false }
    const v = tc.check(parsed)
    if (v.pass) passed++
    console.log(`[${v.pass ? 'PASS' : 'FAIL'}] ${tc.id} (${res.durationMs}ms) -> ${v.detail}`)
  }
  const avgMs = Math.round(totalMs / cases.length)
  console.log(`SCORE (${target.label}): ${passed}/${cases.length} (${Math.round((passed / cases.length) * 100)}%) | avg: ${avgMs}ms | total: ${(totalMs / 1000).toFixed(1)}s`)
  return { label: target.label, passed, total: cases.length, avgMs, totalSec: (totalMs / 1000).toFixed(1) }
}

async function main() {
  const args = process.argv.slice(2)
  const suiteArg = args.find((a) => a.startsWith('--suite='))?.split('=')[1] || 'all'
  const modelFilters = args.filter((a) => !a.startsWith('--'))

  const selectedCases = suiteArg === 'all' ? CASES : CASES.filter((c) => c.suite === suiteArg)
  const allTargets: Target[] = [
    { label: 'gemini-round-robin (3.5/3.1)', backend: 'gemini' },
    { label: 'qwen2.5:3b', backend: 'ollama', ollamaModel: 'qwen2.5:3b' },
    { label: 'qwen3.5:2b', backend: 'ollama', ollamaModel: 'qwen3.5:2b' },
    { label: 'lfm3:latest', backend: 'ollama', ollamaModel: 'lfm3:latest' },
  ]
  const targets =
    modelFilters.length > 0
      ? allTargets.filter((t) => modelFilters.some((f) => t.label.toLowerCase().includes(f.toLowerCase())))
      : allTargets

  const summaries = []
  for (const t of targets) {
    summaries.push(await runTarget(t, selectedCases))
  }
  console.log('\n========== SUMMARY ==========')
  for (const s of summaries) {
    console.log(`${s.label.padEnd(30)} : ${s.passed}/${s.total} (${Math.round((s.passed / s.total) * 100)}%) | avg ${s.avgMs}ms | total ${s.totalSec}s`)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

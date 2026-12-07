import { describe, it, expect } from 'vitest'
import { ToolCallParser } from '../../src/main/services/agent/parser'

describe('ToolCallParser', () => {
  it('parses a fenced ```tool block (protocol v2)', () => {
    const raw = '```tool\n{"tool":"read_file","args":{"AbsolutePath":"src/a.ts"}}\n```'
    const parsed = ToolCallParser.parse(raw)
    expect(parsed.toolCalls).toHaveLength(1)
    expect(parsed.toolCalls[0].name).toBe('read_file')
    expect(parsed.toolCalls[0].arguments.AbsolutePath).toBe('src/a.ts')
    expect(parsed.cleanContent).toBe('')
  })

  it('uses the last complete fenced block and ignores an incomplete trailing one', () => {
    const raw = [
      '```tool',
      '{"tool":"read_file","args":{"AbsolutePath":"first.ts"}}',
      '```',
      '```tool',
      '{"tool":"read_file","args":{"AbsolutePath":"second.ts"}}',
      '```',
    ].join('\n')
    const parsed = ToolCallParser.parse(raw)
    expect(parsed.toolCalls).toHaveLength(1)
    expect(parsed.toolCalls[0].arguments.AbsolutePath).toBe('second.ts')
  })

  it('marks an unclosed fenced tool block as truncated', () => {
    const raw = '```tool\n{"tool":"write_file","args":{"TargetFile":"a.ts","CodeContent":"const x = 1'
    const parsed = ToolCallParser.parse(raw)
    expect(parsed.truncated).toBe(true)
  })

  it('strips the optional completion sentinel', () => {
    const raw = '{"tool_call_name":"finish","parameter":{"summary":"done"}} [[TASK_COMPLETE]]'
    const parsed = ToolCallParser.parse(raw)
    expect(parsed.finished).toBe(true)
    expect(parsed.cleanContent).toBe('done')
  })

  it('marks an unclosed mutating JSON envelope as truncated', () => {
    const raw = '{"tool_call_name":"write_file","parameter":{"TargetFile":"a.ts","CodeContent":"const x = 1'
    const parsed = ToolCallParser.parse(raw)
    expect(parsed.truncated).toBe(true)
  })

  it('does not mark a complete envelope as truncated', () => {
    const raw = '{"tool_call_name":"write_file","parameter":{"TargetFile":"a.ts","CodeContent":"const x = 1"}}'
    const parsed = ToolCallParser.parse(raw)
    expect(parsed.truncated).toBeFalsy()
    expect(parsed.toolCalls).toHaveLength(1)
  })

  it('marks an unclosed XML tool block as truncated', () => {
    const raw = '<tool_call name="write_file">\n{"TargetFile":"a.ts","CodeContent":"const x = 1"}\n'
    const parsed = ToolCallParser.parse(raw)
    expect(parsed.truncated).toBe(true)
  })

  it('carries a finish verification justification', () => {
    const raw = '{"tool_call_name":"finish","parameter":{"summary":"done","VerificationJustification":"no tests in repo"}}'
    const parsed = ToolCallParser.parse(raw)
    expect(parsed.finished).toBe(true)
    expect(parsed.verificationJustification).toBe('no tests in repo')
  })

  it('extracts thinking blocks and clean text', () => {
    const raw = `<thought>
I need to check the package.json file.
</thought>
I will now read the file to check dependencies.`

    const parsed = ToolCallParser.parse(raw)
    expect(parsed.thinking?.content).toBe('I need to check the package.json file.')
    expect(parsed.cleanContent).toBe('I will now read the file to check dependencies.')
    expect(parsed.toolCalls.length).toBe(0)
  })

  it('extracts tool calls with JSON arguments', () => {
    const raw = `Let me run the test suite.

<tool_call name="run_command">
{
  "CommandLine": "npm test",
  "Cwd": "./"
}
</tool_call>`

    const parsed = ToolCallParser.parse(raw)
    expect(parsed.cleanContent).toBe('Let me run the test suite.')
    expect(parsed.toolCalls.length).toBe(1)
    expect(parsed.toolCalls[0].name).toBe('run_command')
    expect(parsed.toolCalls[0].arguments).toEqual({
      CommandLine: 'npm test',
      Cwd: './',
    })
  })

  it('gracefully salvages DSML format into valid tool calls to prevent infinite format loops', () => {
    const raw = `<thought>
Examining the main game file.
</thought>
Let me examine mainGame.cpp structure.

<｜｜DSML｜｜ calls>
<｜｜DSML｜｜ invoke name="run_command">
<｜｜DSML｜｜ parameter name="CommandLine" string="true">grep -n 'InitWindow|BeginDrawing' mainGame.cpp</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>`

    const parsed = ToolCallParser.parse(raw)
    expect(parsed.toolCalls.length).toBe(1)
    expect(parsed.toolCalls[0].name).toBe('run_command')
    expect(parsed.toolCalls[0].arguments).toEqual({
      CommandLine: "grep -n 'InitWindow|BeginDrawing' mainGame.cpp",
    })
    expect(parsed.cleanContent).toBe('Let me examine mainGame.cpp structure.')
  })

  it('salvages DSML format with JSON body', () => {
    const raw = `<｜｜DSML｜｜ calls>
<｜｜DSML｜｜ invoke name="grep_search">
{
  "Query": "(?i)research.?interest",
  "Path": "."
}
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>`

    const parsed = ToolCallParser.parse(raw)
    expect(parsed.toolCalls.length).toBe(1)
    expect(parsed.toolCalls[0].name).toBe('grep_search')
    expect(parsed.toolCalls[0].arguments).toEqual({
      Query: '(?i)research.?interest',
      Path: '.',
    })
  })

  it('parses standard XML tool calls reliably with complex JSON parameters', () => {
    const raw = `<thought>
Searching codebase for people tab.
</thought>
I will search for the people tab components.
<tool_call name="grep_search">
{
  "Query": "[Rr]esearch [Ii]nterest",
  "Path": "src/contents"
}
</tool_call>`

    const parsed = ToolCallParser.parse(raw)
    expect(parsed.toolCalls.length).toBe(1)
    expect(parsed.toolCalls[0].name).toBe('grep_search')
    expect(parsed.toolCalls[0].arguments).toEqual({
      Query: '[Rr]esearch [Ii]nterest',
      Path: 'src/contents',
    })
    expect(parsed.cleanContent).toBe('I will search for the people tab components.')
  })

  it('handles abandoned unclosed tags followed by valid tool calls', () => {
    const raw = `Let me read the control function.

<tool_call name="read_file">

read what file?
The user is asking what file. Let me read mainGame.cpp.

<tool_call name="read_file">
{
  "AbsolutePath": "/home/faiq/mainGame.cpp",
  "StartLine": 2154
}
</tool_call>`

    const parsed = ToolCallParser.parse(raw)
    expect(parsed.toolCalls.length).toBe(1)
    expect(parsed.toolCalls[0].name).toBe('read_file')
    expect(parsed.toolCalls[0].arguments).toEqual({
      AbsolutePath: '/home/faiq/mainGame.cpp',
      StartLine: 2154,
    })
  })

  it('detects tool call attempts even when broken', () => {
    expect(ToolCallParser.hasToolCallAttempt('<tool_call name="read_file"> broken content')).toBe(true)
    expect(ToolCallParser.hasToolCallAttempt('<||DSML|| invoke name="run_command">')).toBe(true)
    expect(ToolCallParser.hasToolCallAttempt('Just plain conversational response with no tools')).toBe(false)
  })

  it('formats tool results into Markdown format for next turn', () => {
    const result = {
      toolCallId: 'call_123',
      name: 'run_command',
      output: 'All 5 tests passed',
      exitCode: 0,
      isError: false,
    }

    const md = ToolCallParser.formatToolResult(result)
    expect(md).toContain('### Tool Result: `run_command`')
    expect(md).toContain('- **Status**: Success')
    expect(md).toContain('- **Exit Code**: 0')
    expect(md).toContain('All 5 tests passed')
  })

  it('safely extracts CodeContent containing unescaped quotes without truncating to 25 bytes', () => {
    // Exact failure case from the audit log
    const raw = `<tool_call name="write_file">
{
  "TargetFile": "src/components/MembersSection.tsx",
  "CodeContent": "import { useState } from "react";
import { translations } from "../contents/translations";

export function MembersSection() {
  return <div>Members</div>;
}
"
}
</tool_call>`

    const parsed = ToolCallParser.parse(raw)
    expect(parsed.toolCalls.length).toBe(1)
    expect(parsed.toolCalls[0].name).toBe('write_file')
    expect(parsed.toolCalls[0].arguments.TargetFile).toBe('src/components/MembersSection.tsx')
    // Crucial check: length must NOT be 25 bytes!
    expect(parsed.toolCalls[0].arguments.CodeContent.length).toBeGreaterThan(100)
    expect(parsed.toolCalls[0].arguments.CodeContent).toContain('MembersSection')
    expect(parsed.toolCalls[0].arguments.CodeContent).toContain('translations')
  })

  it('rejects truncated single-line code fragments in write_file so format recovery can trigger', () => {
    const raw = `<tool_call name="write_file">
{
  "TargetFile": "src/components/MembersSection.tsx",
  "CodeContent": "import { useState } from "
}
</tool_call>`

    const parsed = ToolCallParser.parse(raw)
    // Should be filtered out to prevent 25-byte destructive writes
    expect(parsed.toolCalls.length).toBe(0)
    expect(ToolCallParser.hasToolCallAttempt(raw)).toBe(true)
  })
})

describe('ToolCallParser JSON envelope', () => {
  const call = '{"thought":"look","tool_call_name":"read_file","parameter":{"AbsolutePath":"src/a.ts"}}'

  it('parses a plain envelope', () => {
    const p = ToolCallParser.parse(call)
    expect(p.thinking?.content).toBe('look')
    expect(p.toolCalls).toHaveLength(1)
    expect(p.toolCalls[0].name).toBe('read_file')
    expect(p.toolCalls[0].arguments.AbsolutePath).toBe('src/a.ts')
  })

  it('tolerates fences and surrounding prose', () => {
    const p = ToolCallParser.parse('Sure!\n```json\n' + call + '\n```\nDone.')
    expect(p.toolCalls[0].name).toBe('read_file')
  })

  it('salvages unescaped quotes in code content', () => {
    const raw = '{"thought":"write","tool_call_name":"write_file","parameter":{"TargetFile":"a.ts","CodeContent":"const s = "hi";\nexport {}"}}'
    const p = ToolCallParser.parse(raw)
    expect(p.toolCalls[0].name).toBe('write_file')
    expect(p.toolCalls[0].arguments.TargetFile).toBe('a.ts')
    expect(p.toolCalls[0].arguments.CodeContent).toContain('const s = "hi";')
  })

  it('finish ends the task with its summary', () => {
    const p = ToolCallParser.parse('{"thought":"ok","tool_call_name":"finish","parameter":{"summary":"All done"}}')
    expect(p.finished).toBe(true)
    expect(p.cleanContent).toBe('All done')
    expect(p.toolCalls).toHaveLength(0)
  })

  it('reports a format error when tool_call_name is not a string', () => {
    const p = ToolCallParser.parse('{"thought":"x","tool_call_name":null,"parameter":{}}')
    expect(p.formatError).toMatch(/finish/)
    expect(p.toolCalls).toHaveLength(0)
  })

  it('preserves incomplete calls as invalid rather than silently dropping them', () => {
    const p = ToolCallParser.parse(`[
      {"tool_call_name":"write_file","parameter":{"TargetFile":"src/a.ts"}},
      {"tool_call_name":"read_file","parameter":{"AbsolutePath":"src/b.ts"}}
    ]`)
    expect(p.toolCalls).toHaveLength(1)
    expect(p.invalidToolCalls).toHaveLength(1)
    expect(p.invalidToolCalls?.[0].name).toBe('write_file')
    expect(p.invalidToolCalls?.[0].error).toContain('CodeContent')
  })

  it('parses batched tool calls in a JSON array', () => {
    const batch = `[
      {"thought":"Inspect dir","tool_call_name":"list_directory","parameter":{"DirectoryPath":"src"}},
      {"thought":"Search App","tool_call_name":"grep_search","parameter":{"Query":"App"}}
    ]`
    const p = ToolCallParser.parse(batch)
    expect(p.toolCalls).toHaveLength(2)
    expect(p.toolCalls[0].name).toBe('list_directory')
    expect(p.toolCalls[0].arguments.DirectoryPath).toBe('src')
    expect(p.toolCalls[1].name).toBe('grep_search')
    expect(p.toolCalls[1].arguments.Query).toBe('App')
  })

  it('parses multiple consecutive JSON tool envelopes', () => {
    const multi = `{"thought":"one","tool_call_name":"list_directory","parameter":{"DirectoryPath":"."}}
{"thought":"two","tool_call_name":"grep_search","parameter":{"Query":"main"}}`
    const p = ToolCallParser.parse(multi)
    expect(p.toolCalls).toHaveLength(2)
    expect(p.toolCalls[0].name).toBe('list_directory')
    expect(p.toolCalls[1].name).toBe('grep_search')
  })

  it('parses check_capabilities tool and normalizes capability aliases', () => {
    const rawDirect = `{"thought": "inspecting tools", "tool_call_name": "check_capabilities", "parameter": {}}`
    const p1 = ToolCallParser.parse(rawDirect)
    expect(p1.toolCalls).toHaveLength(1)
    expect(p1.toolCalls[0].name).toBe('check_capabilities')

    const rawAliasListTools = `{"thought": "what tools exist", "tool_call_name": "list_tools", "parameter": {}}`
    const p2 = ToolCallParser.parse(rawAliasListTools)
    expect(p2.toolCalls).toHaveLength(1)
    expect(p2.toolCalls[0].name).toBe('check_capabilities')

    const rawAliasListSkills = `{"thought": "what skills exist", "tool_call_name": "list_skills", "parameter": {}}`
    const p3 = ToolCallParser.parse(rawAliasListSkills)
    expect(p3.toolCalls).toHaveLength(1)
    expect(p3.toolCalls[0].name).toBe('check_capabilities')
  })

  it('diagnoses malformed tool call for check_capabilities without flagging as unknown tool', () => {
    // Missing matching brace in JSON
    const malformed = `{"thought": "check", "tool_call_name": "check_capabilities", "parameter": {`
    const diag = ToolCallParser.diagnoseFailure(malformed)
    expect(diag.type).toBe('SYNTAX_ERROR')
    expect(diag.toolName).toBe('check_capabilities')
  })

  it('prevents truncating replace_file_content when code contains string ternaries with colons', () => {
    // Unescaped quotes in code string (simulating web-chat raw format)
    const raw = `{
"thought": "Change scroll behavior to respect reduced motion.",
"tool_call_name": "replace_file_content",
"parameter": {
"TargetFile": "src/pages/LandingPage.tsx",
"TargetContent": " window.scrollTo({ top: 0, behavior: \\"smooth\\" });",
"ReplacementContent": " window.scrollTo({ top: 0, behavior: reduceMotion ? \\"auto\\" : \\"smooth\\" });"
}
}`
    const p = ToolCallParser.parse(raw)
    expect(p.toolCalls).toHaveLength(1)
    expect(p.toolCalls[0].name).toBe('replace_file_content')
    const repl = p.toolCalls[0].arguments.ReplacementContent
    expect(repl).toContain('reduceMotion ? "auto" : "smooth"')
    expect(repl).not.toBe(' window.scrollTo({ top: 0')
  })

  it('prevents truncating write_file when code contains JS object literals, ternaries, and JSX', () => {
    const fullCode = `import { useEffect, lazy, Suspense } from "react";
import { useParams, useLocation } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { Navbar } from "../components/Navbar";
import { Footer } from "../components/Footer";

const HighlightPage = lazy(() =>
 import("./HighlightPage").then((m) => ({ default: m.HighlightPage }))
);

export function LandingPage() {
  const reduceMotion = useReducedMotion();
  useEffect(() => {
    const behavior = reduceMotion ? "auto" : "smooth";
    window.scrollTo({ top: 0, behavior });
  }, [reduceMotion]);

  return (
    <Helmet>
      <meta name="description" content="Welcome to the Lab" />
    </Helmet>
  );
}`

    const raw = `{
"thought": "Rewrite file",
"tool_call_name": "write_file",
"parameter": {
"TargetFile": "src/pages/LandingPage.tsx",
"CodeContent": ${JSON.stringify(fullCode)}
}
}`
    const p = ToolCallParser.parse(raw)
    expect(p.toolCalls).toHaveLength(1)
    expect(p.toolCalls[0].name).toBe('write_file')
    expect(p.toolCalls[0].arguments.CodeContent).toBe(fullCode)
  })

  describe('Markdown Protocol (AnythingButProPlan format)', () => {
    it('parses ===Need=== extra file info request into read_file tool calls', () => {
      const raw = `===Plan===
- [ ] Read database config
- [ ] Update database port
======
===Need===
src/config/db.ts
src/server.ts
======
===Files===
None
======
===Explanation===
I need to inspect db.ts and server.ts before modifying the connection pool.
======`

      const p = ToolCallParser.parse(raw)
      expect(p.finished).toBeFalsy()
      expect(p.toolCalls).toHaveLength(2)
      expect(p.toolCalls[0].name).toBe('read_file')
      expect(p.toolCalls[0].arguments.AbsolutePath).toBe('src/config/db.ts')
      expect(p.toolCalls[1].name).toBe('read_file')
      expect(p.toolCalls[1].arguments.AbsolutePath).toBe('src/server.ts')
      expect(p.thinking?.content).toContain('Read database config')
      expect(p.cleanContent).toContain('I need to inspect db.ts and server.ts')
    })

    it('parses inline Read: <path> directives as read_file tool calls', () => {
      const raw = `Read: src/utils/math.ts
Read: src/utils/string.ts

===Explanation===
Need more context on helper functions.
======`

      const p = ToolCallParser.parse(raw)
      expect(p.toolCalls).toHaveLength(2)
      expect(p.toolCalls[0].name).toBe('read_file')
      expect(p.toolCalls[0].arguments.AbsolutePath).toBe('src/utils/math.ts')
      expect(p.toolCalls[1].name).toBe('read_file')
      expect(p.toolCalls[1].arguments.AbsolutePath).toBe('src/utils/string.ts')
    })

    it('parses full file writes and debug commands', () => {
      const raw = `===Files===
File: src/index.ts
\`\`\`typescript
export const greeting = "hello world";
\`\`\`
======
===Explanation===
Created index.ts with greeting.
======
===Debug===
\`\`\`bash
npm test
npm run typecheck
\`\`\`
======`

      const p = ToolCallParser.parse(raw)
      expect(p.toolCalls).toHaveLength(3)
      expect(p.toolCalls[0].name).toBe('write_file')
      expect(p.toolCalls[0].arguments.TargetFile).toBe('src/index.ts')
      expect(p.toolCalls[0].arguments.CodeContent).toBe('export const greeting = "hello world";')

      expect(p.toolCalls[1].name).toBe('run_command')
      expect(p.toolCalls[1].arguments.CommandLine).toBe('npm test')

      expect(p.toolCalls[2].name).toBe('run_command')
      expect(p.toolCalls[2].arguments.CommandLine).toBe('npm run typecheck')
    })

    it('parses SEARCH/REPLACE patches into replace_file_content calls', () => {
      const raw = `===Files===
File: src/app.ts
<<<<<<< SEARCH
const port = 3000;
=======
const port = 8080;
>>>>>>> REPLACE
======
===Explanation===
Switched port to 8080.
======`

      const p = ToolCallParser.parse(raw)
      expect(p.toolCalls).toHaveLength(1)
      expect(p.toolCalls[0].name).toBe('replace_file_content')
      expect(p.toolCalls[0].arguments.TargetFile).toBe('src/app.ts')
      expect(p.toolCalls[0].arguments.TargetContent).toBe('const port = 3000;')
      expect(p.toolCalls[0].arguments.ReplacementContent).toBe('const port = 8080;')
    })

    it('parses file deletions (Delete: <path>) into delete_file calls', () => {
      const raw = `===Files===
Delete: src/old-util.ts
======
===Explanation===
Deleted deprecated utility.
======`

      const p = ToolCallParser.parse(raw)
      expect(p.toolCalls).toHaveLength(1)
      expect(p.toolCalls[0].name).toBe('delete_file')
      expect(p.toolCalls[0].arguments.TargetFile).toBe('src/old-util.ts')
    })

    it('parses completion when Files is None and no pending actions', () => {
      const raw = `===Files===
None
======
===Explanation===
All changes verified and task is complete.
======
===Debug===
None
======`

      const p = ToolCallParser.parse(raw)
      expect(p.finished).toBe(true)
      expect(p.cleanContent).toBe('All changes verified and task is complete.')
      expect(p.toolCalls).toHaveLength(0)
    })

    it('unwraps outer markdown fence wrapping the protocol response', () => {
      const inner = `===Files===
File: src/hello.ts
\`\`\`typescript
console.log("hi");
\`\`\`
======
===Explanation===
Added greeting.
======`
      const raw = '```markdown\n' + inner + '\n```'

      const p = ToolCallParser.parse(raw)
      expect(p.toolCalls).toHaveLength(1)
      expect(p.toolCalls[0].name).toBe('write_file')
      expect(p.toolCalls[0].arguments.TargetFile).toBe('src/hello.ts')
    })

    it('robustly parses real-world LLM variations (single = delimiters, un-fenced Bash in Debug, 10 Need files)', () => {
      const raw = `=Plan=
[x] Acknowledge Turn 2 recovery and authoritative task ("audit this code base")
[>] Identify key modified and core files to inspect for the audit
[ ] Read core implementation, parser, session, IPC, and renderer files
[ ] Run static checks/tests and summarize audit findings
======

=Need=
src/main/ipc/handlers/ai-handlers.ts
src/main/services/session/session-engine.ts
src/main/services/session/turn-builder.ts
src/main/services/session/context-budget.ts
src/main/services/session/output-guard.ts
src/main/services/session/response-protocol.ts
src/main/services/coding/prompt-builder.ts
src/main/services/coding/response-parser/index.ts
src/main/services/coding/response-parser/markdown-parser.ts
src/main/services/coding/response-parser/path-heuristics.ts
=Files=
None
=Explanation=
Recovering Turn 2 for task "audit this code base". Requesting the primary IPC, session orchestration, prompt/response parsing, and guard files first so we can inspect control flow, error handling, edge cases, and test coverage.
=Debug=

Bash
git status -s && npm run typecheck
======`

      const p = ToolCallParser.parse(raw)
      expect(p.formatError).toBeUndefined()
      expect(p.toolCalls.length).toBe(11) // 10 read_file + 1 run_command

      const readCalls = p.toolCalls.filter((c) => c.name === 'read_file')
      expect(readCalls).toHaveLength(10)
      expect(readCalls[0].arguments.AbsolutePath).toBe('src/main/ipc/handlers/ai-handlers.ts')
      expect(readCalls[9].arguments.AbsolutePath).toBe('src/main/services/coding/response-parser/path-heuristics.ts')

      const cmdCalls = p.toolCalls.filter((c) => c.name === 'run_command')
      expect(cmdCalls).toHaveLength(1)
      expect(cmdCalls[0].arguments.CommandLine).toBe('git status -s && npm run typecheck')

      expect(p.thinking?.content).toContain('audit this code base')
    })

    it('robustly parses debug commands when Need and Files are None', () => {
      const raw = `=Plan=
[x] Review Run State and Strict Response Requirement for codebase audit
[>] Provide structured codebase audit plan and guidance for the modified modules
[ ] Inspect target files or diffs once provided in conversation
======

=Need=
None
=Files=
None
=Explanation=
Ready to inspect.
=Debug=

Bash
git status -s && git diff --stat && npm run typecheck && npm run lint && npm test
======`

      const p = ToolCallParser.parse(raw)
      expect(p.formatError).toBeUndefined()
      expect(p.toolCalls).toHaveLength(1)
      expect(p.toolCalls[0].name).toBe('run_command')
      expect(p.toolCalls[0].arguments.CommandLine).toBe(
        'git status -s && git diff --stat && npm run typecheck && npm run lint && npm test',
      )
    })

    it('tolerates markdown heading sections (## Need, ## Files, ## Debug) and relaxed patch markers', () => {
      const raw = `## Plan
- [x] plan step

## Need
- src/config.ts
- \`src/utils.ts\`

## Files
### src/config.ts
<<<<< SEARCH
const DEBUG = false
=====
const DEBUG = true
>>>>> REPLACE

## Debug
$ npm test
`

      const p = ToolCallParser.parse(raw)
      expect(p.toolCalls.length).toBe(4) // 2 read_file, 1 replace_file_content, 1 run_command
      expect(p.toolCalls[0].name).toBe('read_file')
      expect(p.toolCalls[0].arguments.AbsolutePath).toBe('src/config.ts')
      expect(p.toolCalls[1].name).toBe('read_file')
      expect(p.toolCalls[1].arguments.AbsolutePath).toBe('src/utils.ts')
      expect(p.toolCalls[2].name).toBe('replace_file_content')
      expect(p.toolCalls[2].arguments.TargetFile).toBe('src/config.ts')
      expect(p.toolCalls[2].arguments.TargetContent).toBe('const DEBUG = false')
      expect(p.toolCalls[2].arguments.ReplacementContent).toBe('const DEBUG = true')
      expect(p.toolCalls[3].name).toBe('run_command')
      expect(p.toolCalls[3].arguments.CommandLine).toBe('npm test')
    })
  })
})

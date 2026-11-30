// 假的 codex：依 FAKE_CODEX_SEQ（逗號分隔，依呼叫次數取用；用完重複最後一個）或 FAKE_CODEX_MODE 決定行為。
// 模式：ok、quota_stderr（stderr 含 usage_limit_reached + exit 1）、quota_text_ok（回覆含額度字樣、exit 0）、
//       fail（exit 3）、empty（exit 0 但沒有輸出）、sleep。
// 每次呼叫把 argv、stdin 與當時 auth.json 的 email 追加到 FAKE_CODEX_LOG（JSON 一行）。
const fs = require('node:fs')
const path = require('node:path')
const argv = process.argv.slice(2)

function email() {
  try {
    const home = process.env.SWITCHPILOT_CODEX_HOME || process.env.CLAUDE_SWITCHER_CODEX_HOME
    const auth = JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf-8'))
    const p = auth.tokens.id_token.split('.')[1]
    return JSON.parse(Buffer.from(p, 'base64url').toString('utf-8')).email
  } catch {
    return null
  }
}

let n = 0
const counter = process.env.FAKE_CODEX_COUNTER
if (counter) {
  try {
    n = Number(fs.readFileSync(counter, 'utf-8')) || 0
  } catch {}
  fs.writeFileSync(counter, String(n + 1))
}
const seq = (process.env.FAKE_CODEX_SEQ || process.env.FAKE_CODEX_MODE || 'ok').split(',')
const mode = seq[Math.min(n, seq.length - 1)]

const chunks = []
process.stdin.on('data', (d) => chunks.push(d))
process.stdin.on('end', () => {
  const stdin = Buffer.concat(chunks).toString('utf-8')
  if (process.env.FAKE_CODEX_LOG)
    fs.appendFileSync(
      process.env.FAKE_CODEX_LOG,
      JSON.stringify({ argv, stdin, email: email(), mode }) + '\n'
    )
  const oi = argv.indexOf('-o')
  const out = oi >= 0 ? argv[oi + 1] : null
  const writeOut = (t) => out && fs.writeFileSync(out, t)

  switch (mode) {
    case 'ok':
      writeOut('done: codex 實作完成\n')
      break
    case 'quota_stderr':
      process.stderr.write('Error: {"error":{"type":"usage_limit_reached","message":"limit"}}\n')
      process.exitCode = 1
      break
    case 'quota_text_ok':
      writeOut('已完成。文件提到 usage_limit_reached 與 rate_limit_exceeded 的處理方式。\n')
      break
    case 'fail':
      process.stderr.write('unexpected failure\n')
      process.exitCode = 3
      break
    case 'empty':
      break
    case 'sleep': {
      const ms = Number(process.env.FAKE_CODEX_SLEEP_MS) || 30000
      setTimeout(() => writeOut('done\n'), ms)
      break
    }
  }
})

// 假的 copilot：依 FAKE_COPILOT_SEQ（逗號分隔，依呼叫次數取用；用完重複最後一個）或 FAKE_COPILOT_MODE 決定行為。
// 模式：ok、quota（stderr 含額度用完字樣 + exit 1）、quota_text_ok（stdout 含額度字樣、exit 0）、fail（exit 3）。
// 每次呼叫把 argv、token 末 4 碼與 GH_TOKEN 是否存在追加到 FAKE_COPILOT_LOG（JSON 一行；不寫完整 token）。
const fs = require('node:fs')
const argv = process.argv.slice(2)

let n = 0
const counter = process.env.FAKE_COPILOT_COUNTER
if (counter) {
  try {
    n = Number(fs.readFileSync(counter, 'utf-8')) || 0
  } catch {}
  fs.writeFileSync(counter, String(n + 1))
}
const seq = (process.env.FAKE_COPILOT_SEQ || process.env.FAKE_COPILOT_MODE || 'ok').split(',')
const mode = seq[Math.min(n, seq.length - 1)]
const tok = process.env.COPILOT_GITHUB_TOKEN
if (process.env.FAKE_COPILOT_LOG)
  fs.appendFileSync(
    process.env.FAKE_COPILOT_LOG,
    JSON.stringify({
      argv,
      mode,
      hasToken: !!tok,
      tokenTail: tok ? tok.slice(-4) : null,
      hasGhToken: process.env.GH_TOKEN !== undefined,
      hasGithubToken: process.env.GITHUB_TOKEN !== undefined
    }) + '\n'
  )

switch (mode) {
  case 'ok':
    process.stdout.write('done: copilot 實作完成\n')
    break
  case 'quota':
    process.stderr.write('You have exceeded your premium request allowance\n')
    process.exitCode = 1
    break
  case 'quota_text_ok':
    process.stdout.write('已完成。文件提到 exceeded your premium request allowance 的處理方式。\n')
    break
  case 'fail':
    process.stderr.write('unexpected failure\n')
    process.exitCode = 3
    break
}

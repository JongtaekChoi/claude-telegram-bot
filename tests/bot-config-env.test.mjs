// 세션이 어느 봇인지 cwd 로 추측하면 안 된다.
//
// 사고 모양: 프로젝트 하위 폴더에서 `ctb send` 를 치면 resolveConfig 가 cwd 에서 config 를
// 못 찾아 설치 폴더의 config(= 다른 봇)로 떨어진다. 텔레그램 chat id 는 봇을 가리지 않으므로
// 전송은 "성공"으로 찍힌 채 다른 봇의 방으로 들어간다. 에러가 없어서 아무도 모른다.
//
// 그래서 세션을 띄울 때 BOT_CONFIG 를 박는다. 방(CTB_CHAT_ID)과 짝이다.
// 일부러 다른 봇에 보내는 길은 열려 있어야 한다 — config 인자가 BOT_CONFIG 를 이긴다.
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT } from "./helpers/extract.mjs";
import { ok, eq, report } from "./helpers/assert.mjs";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "ctb-botcfg-")));
const sub = join(dir, "projects", "deep");        // config 가 없는 하위 폴더
mkdirSync(sub, { recursive: true });
mkdirSync(join(dir, ".claude-bot"));

// 띄워진 세션의 env 를 적어 두는 가짜 provider.
const dump = join(dir, "dump-env.sh");
const envOut = join(dir, "child-env.txt");
writeFileSync(dump, `#!/bin/sh\nprintf 'BOT_CONFIG=%s\\nCTB_CHAT_ID=%s\\n' "$BOT_CONFIG" "$CTB_CHAT_ID" > ${envOut}\n`);
chmodSync(dump, 0o755);

const cfgPath = join(dir, "config.json");
writeFileSync(cfgPath, JSON.stringify({ token: "x", allowedChatId: ["111"], claudeBin: dump }));
writeFileSync(join(dir, ".claude-bot", "state.json"),
  JSON.stringify({ sessions: { "111": { title: "DM" } } }));

// 다른 봇 — 이쪽으로 조용히 떨어지는 게 사고였다.
const otherDir = realpathSync(mkdtempSync(join(tmpdir(), "ctb-other-")));
const otherCfg = join(otherDir, "config.json");
writeFileSync(otherCfg, JSON.stringify({ token: "y", allowedChatId: ["111"] }));
mkdirSync(join(otherDir, ".claude-bot"));
writeFileSync(join(otherDir, ".claude-bot", "state.json"),
  JSON.stringify({ sessions: { "111": { title: "다른 봇의 DM" } } }));

const run = (args, env = {}, cwd = dir) => spawnSync(process.execPath, [join(ROOT, "ctb.mjs"), ...args], {
  cwd, encoding: "utf8", input: "",
  env: { ...process.env, BOT_CONFIG: "", CTB_CHAT_ID: "", ...env },
});

{
  // 띄운 세션에 봇과 방이 같이 실린다.
  const r = run(["--chat", "111"]);
  ok("세션이 떴다", existsSync(envOut), r.stderr);
  const got = existsSync(envOut) ? readFileSync(envOut, "utf8") : "";
  ok("세션 env 에 BOT_CONFIG 가 실린다", got.includes(`BOT_CONFIG=${cfgPath}`), got);
  ok("방도 같이 실린다 (짝이다)", got.includes("CTB_CHAT_ID=111"), got);
}
{
  // 하위 폴더에서 쳐도 BOT_CONFIG 가 있으면 자기 봇으로 간다. 이게 사고를 막는 지점이다.
  const r = run(["rooms"], { BOT_CONFIG: cfgPath }, sub);
  eq("하위 폴더에서도 성공", r.status, 0);
  ok("BOT_CONFIG 가 가리킨 봇을 쓴다", r.stderr.includes(cfgPath), r.stderr);
  ok("설치 폴더의 config 로 떨어지지 않는다", !r.stderr.includes(join(ROOT, "config.json")), r.stderr);
}
{
  // 일부러 다른 봇으로 가는 길은 막히지 않는다 — 인자가 BOT_CONFIG 를 이긴다.
  const r = run(["rooms", otherCfg], { BOT_CONFIG: cfgPath }, sub);
  eq("다른 봇 config 를 명시하면 성공", r.status, 0);
  ok("명시한 config 가 이긴다", r.stderr.includes(otherCfg), r.stderr);
  ok("그 봇의 방이 보인다", r.stdout.includes("다른 봇의 DM"), r.stdout);
}

report("bot-config-env");

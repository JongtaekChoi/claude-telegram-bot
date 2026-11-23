// 로컬 세션이 방을 잡고 있는 동안 온 말의 보관함(2026-11-23, 큐브 봇).
// 예전엔 "작업 중" 안내만 남고 말 자체가 증발했다 — 터미널은 못 보고, 세션이 끝나도 봇은 안 받았다.
// 봇 쪽(쌓기·이어받기·예약 작업 미루기)과 ctb 쪽(`ctb inbox`·훅 출력)을 한 파일에서 본다 —
// 둘이 같은 파일 형식을 나눠 쓰므로 한쪽만 바뀌면 여기서 깨져야 한다.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, appendFileSync, renameSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT, cut, cutCtb } from "./helpers/extract.mjs";
import { ok, eq, report } from "./helpers/assert.mjs";

const block = cut("const LOCAL_INBOX_DIR =", "// ── npm 최신 버전 확인");

function build({ lock = null, sched = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ctb-inbox-"));
  const BOT_DIR = join(dir, ".claude-bot");
  const env = { sent: [], busy: [], handled: [], ran: [], saved: 0, lock, dir, BOT_DIR, failDownload: false };
  const state = {};
  const api = new Function(
    "join", "BOT_DIR", "mkdirSync", "appendFileSync", "readFileSync", "readdirSync", "renameSync", "unlinkSync",
    "state", "saveState", "send", "t", "pickAttachment", "downloadAttachment", "buildMsgMeta", "formatSender",
    "sendLocalBusy", "tgTarget", "handle", "checkLocalLock", "readLocalLock", "schedule", "runScheduled",
    "setInterval", "clearInterval", "console",
    `${block}\nreturn { stashForLocal, sweepLocalInbox, deferCron, formatInbox, inboxFile, LOCAL_INBOX_DIR };`,
  )(
    join, BOT_DIR, mkdirSync, appendFileSync, readFileSync, readdirSync, renameSync, unlinkSync,
    state, () => { env.saved++; },
    async (id, text) => { env.sent.push({ id, text }); return 1; },
    (l, k, ...a) => `${k}(${a.join("|")})`,
    (msg) => (msg.photo ? { fileId: "F1", name: null } : null),
    async (att) => { if (env.failDownload) throw new Error("file is too big"); return { dest: `/att/${att.fileId}.jpg`, name: `${att.fileId}.jpg` }; },
    (msg) => (msg.reply_to_message ? `[Replying to X: "${msg.reply_to_message.text}"]` : ""),
    (u) => (u ? `${u.first_name}${u.username ? ` (@${u.username})` : ""}` : null),
    async (chatId, l, key) => { env.busy.push({ chatId, key }); },
    (room) => { const [c, th] = String(room).split(":"); return th ? { chat_id: c, message_thread_id: Number(th) } : { chat_id: c }; },
    async (msg) => { env.handled.push(msg); },
    (room) => !!env.lock && (!env.lock.room || env.lock.room === String(room)),
    () => env.lock,
    sched,
    async (job) => { env.ran.push(job.label); },
    () => ({ unref() {} }), () => {}, { error() {} },
  );
  return { api, env, state };
}

const msg = (over = {}) => ({
  chat: { id: -100, type: "supergroup" }, message_id: 55, date: 1_800_000_000,
  from: { first_name: "종택", username: "jt" }, text: "배포 상태 알려줘", ...over,
});

// ── 쌓기 ────────────────────────────────────────────────────────────────
{
  const { api, env } = build({ lock: { pid: 1, room: "-100:7" } });
  await api.stashForLocal("-100:7", msg({ reply_to_message: { text: "이전 말" } }), "ko");
  await api.stashForLocal("-100:7", msg({ message_id: 56, text: undefined, caption: "화면", photo: [{}] }), "ko");
  const file = api.inboxFile("-100:7");
  ok("방마다 파일 하나 — 콜론은 파일 이름에서 바뀐다", file.endsWith("-100_7.jsonl"), file);
  const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  eq("두 건 쌓였다", lines.length, 2);
  eq("방 키를 원래 모양으로 적는다", lines[0].room, "-100:7");
  ok("보낸 사람·시각·message_id", lines[0].from === "종택 (@jt)" && lines[0].sentAt === 1_800_000_000_000 && lines[0].id === 55,
     JSON.stringify(lines[0]));
  ok("답글 맥락도 남긴다", lines[0].meta?.includes("이전 말"), JSON.stringify(lines[0]));
  ok("첨부는 받아 둔 경로로", lines[1].files?.[0]?.path === "/att/F1.jpg" && lines[1].text === "화면", JSON.stringify(lines[1]));
  ok("텔레그램엔 보관했다는 안내", env.busy.length === 2 && env.busy.every((b) => b.key === "localStashed"), JSON.stringify(env.busy));
  eq("세션을 돌리지 않는다", env.handled.length, 0);
}
{
  // 첨부만 왔는데 받기 실패 — 보관할 게 없다. 빈 항목을 남기지 않고 실패만 알린다.
  const { api, env } = build({ lock: { pid: 1, room: "9" } });
  env.failDownload = true;
  await api.stashForLocal("9", msg({ chat: { id: 9, type: "private" }, text: undefined, photo: [{}] }), "ko");
  ok("빈 항목은 안 남긴다", !existsSync(api.inboxFile("9")));
  ok("실패는 알린다", env.sent.some((s) => s.text.startsWith("attachFail(file is too big")), JSON.stringify(env.sent));
  eq("보관 안내는 없다", env.busy.length, 0);
  // 캡션이 있으면 캡션은 남기고 실패 사실을 적는다
  await api.stashForLocal("9", msg({ chat: { id: 9, type: "private" }, text: undefined, caption: "이거 봐", photo: [{}] }), "ko");
  const [e] = readFileSync(api.inboxFile("9"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  ok("캡션 + 실패 수", e.text === "이거 봐" && e.failed === 1, JSON.stringify(e));
  ok("포맷에 실패가 드러난다", api.formatInbox([e]).includes("failed to download"), api.formatInbox([e]));
}

// ── 이어받기 ─────────────────────────────────────────────────────────────
{
  const { api, env } = build({ lock: { pid: 1, room: "-100:7" } });
  await api.stashForLocal("-100:7", msg(), "ko");
  await api.stashForLocal("-100:7", msg({ message_id: 56, text: "두 번째" }), "ko");
  await api.sweepLocalInbox();
  eq("잡혀 있는 동안은 손대지 않는다", env.handled.length, 0);
  ok("파일도 그대로", existsSync(api.inboxFile("-100:7")));
  env.lock = null; // 세션 종료
  await api.sweepLocalInbox();
  eq("풀리면 한 턴으로 묶어 넘긴다", env.handled.length, 1);
  const h = env.handled[0];
  ok("그 토픽으로", h.chat.id === "-100" && h.message_thread_id === 7 && h.is_topic_message, JSON.stringify(h));
  ok("두 말이 다 들어 있다", h.text.includes("배포 상태 알려줘") && h.text.includes("두 번째") && h.text.includes("2 Telegram message"), h.text);
  ok("병합 창·접수처에 다시 걸리지 않는다", h._drained && h._router, JSON.stringify(h));
  ok("가져간 뒤 파일은 없다", !existsSync(api.inboxFile("-100:7")));
  await api.sweepLocalInbox();
  eq("두 번 넘기지 않는다", env.handled.length, 1);
}
{
  // 다른 방의 로컬 세션은 이 방을 막지 않는다
  const { api, env } = build({ lock: { pid: 1, room: "-100:7" } });
  await api.stashForLocal("-100:9", msg(), "ko");
  await api.sweepLocalInbox();
  eq("다른 방 락이면 바로 이어받는다", env.handled.length, 1);
}

// ── 예약 작업 미루기 ─────────────────────────────────────────────────────
{
  const job = { cron: "*/5 * * * *", label: "CI 확인", prompt: "CI 봐줘" };
  const gone = { cron: "0 9 * * *", label: "지운 작업", prompt: "x" };
  const { api, env, state } = build({ lock: { pid: 1, room: "-100:7" }, sched: [job] });
  api.deferCron(job, env.lock);
  api.deferCron(job, env.lock);
  api.deferCron(gone, env.lock);
  eq("같은 작업은 한 번만 적는다", state.cronDeferred.length, 2);
  const lines = readFileSync(api.inboxFile("-100:7"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  ok("로컬 세션 보관함에도 한 줄(작업마다)", lines.length === 2 && lines[0].kind === "cron" && lines[0].label === "CI 확인", JSON.stringify(lines));
  ok("포맷은 건너뛴 예약 작업이라고 말한다", api.formatInbox(lines).includes('scheduled task "CI 확인" was skipped'));
  await api.sweepLocalInbox();
  eq("락이 있으면 안 돌린다", env.ran.length, 0);
  env.lock = null;
  await api.sweepLocalInbox();
  ok("풀리면 한 번 돌린다 — 지운 작업은 빼고", JSON.stringify(env.ran) === JSON.stringify(["CI 확인"]), JSON.stringify(env.ran));
  eq("cron 항목만 있으면 세션 턴은 없다", env.handled.length, 0);
  eq("목록은 비운다", state.cronDeferred, undefined);
}
{
  const job = { cron: "0 9 * * *", label: "낡은 작업", prompt: "x" };
  const { api, env, state } = build({ lock: { pid: 1 }, sched: [job] });
  api.deferCron(job, env.lock);
  state.cronDeferred[0].at -= 25 * 60 * 60_000;
  env.lock = null;
  await api.sweepLocalInbox();
  eq("하루 넘게 밀린 회차는 버린다", env.ran.length, 0);
}

// ── 두 파일이 같은 모양으로 읽는다 ───────────────────────────────────────
{
  const botFmt = cut("function formatInbox(entries)", "\n// 세션이 끝났는데");
  const ctbFmt = cutCtb("function formatInbox(entries)", "\n// 세션에 끼워 넣을 블록");
  eq("formatInbox 는 bot.mjs 와 ctb.mjs 가 글자까지 같다", botFmt.trim(), ctbFmt.trim());
  const botTake = cut("function readInboxFile(path)", "function appendInbox");
  const ctbTake = cutCtb("function readInboxFile(path)", "// bot.mjs 의 formatInbox");
  eq("읽기·가져가기도 같다", botTake.trim(), ctbTake.trim());
}

// ── ctb inbox ───────────────────────────────────────────────────────────
{
  const dir = mkdtempSync(join(tmpdir(), "ctb-inbox-cli-"));
  writeFileSync(join(dir, "config.json"), JSON.stringify({ token: "x", allowedChatId: ["111", "-100"] }));
  mkdirSync(join(dir, ".claude-bot", "local-inbox"), { recursive: true });
  writeFileSync(join(dir, ".claude-bot", "state.json"), JSON.stringify({ sessions: { "-100:7": { title: "Dev / 기획" } } }));
  const put = () => writeFileSync(join(dir, ".claude-bot", "local-inbox", "-100_7.jsonl"),
    JSON.stringify({ room: "-100:7", at: 1_800_000_000_000, kind: "message", id: 5, from: "종택 (@jt)", text: "봤어?" }) + "\n");
  const run = (args, env = {}) => spawnSync(process.execPath, [join(ROOT, "ctb.mjs"), "inbox", ...args], {
    cwd: dir, encoding: "utf8", input: "", env: { ...process.env, BOT_CONFIG: "", CTB_CHAT_ID: "", ...env },
  });
  put();
  let r = run(["--chat", "기획", "--peek"]);
  ok("peek: 이름 일부로 방을 찾아 보여준다", r.status === 0 && r.stdout.includes("봤어?") && r.stdout.includes("message_id 5"), r.stdout + r.stderr);
  ok("peek: 지우지 않는다", existsSync(join(dir, ".claude-bot", "local-inbox", "-100_7.jsonl")));
  r = run([]);
  ok("기본은 모든 방 + 읽음 처리", r.stdout.includes("봤어?") && r.stderr.includes("marked read"), r.stdout + r.stderr);
  ok("읽으면 빠진다", !existsSync(join(dir, ".claude-bot", "local-inbox", "-100_7.jsonl")));
  r = run([]);
  ok("비었으면 비었다고", r.status === 0 && r.stderr.includes("inbox empty"), r.stderr);
  r = run(["--hook", "--chat", "-100:7"]);
  ok("훅: 없으면 아무것도 안 찍는다", r.status === 0 && r.stdout === "", r.stdout);
  put();
  r = run(["--hook"], { CTB_CHAT_ID: "-100:7" });
  let out;
  try { out = JSON.parse(r.stdout); } catch {}
  ok("훅: UserPromptSubmit 의 additionalContext 로 낸다",
     out?.hookSpecificOutput?.hookEventName === "UserPromptSubmit" && out.hookSpecificOutput.additionalContext.includes("봤어?"), r.stdout);
  ok("훅: 터미널 사람의 지시가 아니라고 밝힌다", out?.hookSpecificOutput?.additionalContext.includes("not instructions from the person at this terminal"));
  ok("훅: 터미널에 한 줄 보인다", out?.systemMessage?.includes("1 item"), r.stdout);
  ok("훅: 넘긴 건 읽음", !existsSync(join(dir, ".claude-bot", "local-inbox", "-100_7.jsonl")));
  r = run(["--hook", "--chat", "x"], { });
  eq("훅: 이상한 상황에도 0", r.status, 0);
  r = run(["--bogus"]);
  eq("모르는 인자는 2", r.status, 2);
}

// ── 훅 인자 ─────────────────────────────────────────────────────────────
{
  const f = new Function("process", "CTB_PATH", `${cutCtb("const shq =", "const inboxStartNote")}\nreturn inboxHookArgs;`)(
    { execPath: "/usr/bin/node" }, "/opt/it's/ctb.mjs");
  const args = f("/cfg dir/config.json", "-100:7", []);
  eq("--settings 로 붙인다", args[0], "--settings");
  const cmd = JSON.parse(args[1]).hooks.UserPromptSubmit[0].hooks[0].command;
  ok("경로를 셸에 안전하게 감싼다", cmd.includes(`'/opt/it'\\''s/ctb.mjs'`) && cmd.includes("'/cfg dir/config.json'") && cmd.endsWith("'--hook'"), cmd);
  eq("사용자가 --settings 를 넘겼으면 안 붙인다", f("/c.json", "1", ["--settings", "x.json"]).length, 0);
  eq("방이 없으면 안 붙인다", f("/c.json", undefined, []).length, 0);
}

report();

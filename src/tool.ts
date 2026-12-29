// Door VI: one function tool and the loop that runs it.
// Usage: npm run tool   (or npm run tool -- "Add a scarf for my sister to the gift list.")
// Write your own tool: add it to `tools` and to `runTool` below.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import type OpenAI from "openai";
import { MODEL, createClient, loadConfig, systemMessage } from "./lib/client.js";
import { GIFTS_PATH, logTurn } from "./lib/log.js";

const REMINDERS_PATH = "data/reminders.json";

type Reminder = { task: string; date: string; reason?: string; added: string };
type Gift = { person: string; gift: string; added: string };

const tools: OpenAI.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "add_to_gift_list",
      description: "Add a gift idea for a person to the user's gift list.",
      parameters: {
        type: "object",
        properties: {
          person: { type: "string", description: "Who the gift is for" },
          gift: { type: "string", description: "The gift idea" },
        },
        required: ["person", "gift"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_reminder",
      description:
        "Save a dated reminder for the user. Use what you remember about the user's projects and plans to fill in the task and the reason.",
      parameters: {
        type: "object",
        properties: {
          task: { type: "string", description: "What the user should do" },
          date: { type: "string", description: "The day of the reminder, as YYYY-MM-DD" },
          reason: { type: "string", description: "Why it matters, from what you remember about the user" },
        },
        required: ["task", "date"],
      },
    },
  },
];

function readGifts(): Gift[] {
  return existsSync(GIFTS_PATH) ? (JSON.parse(readFileSync(GIFTS_PATH, "utf8")) as Gift[]) : [];
}

function readReminders(): Reminder[] {
  return existsSync(REMINDERS_PATH) ? (JSON.parse(readFileSync(REMINDERS_PATH, "utf8")) as Reminder[]) : [];
}

function runTool(name: string, rawArgs: string): string {
  if (name === "add_to_gift_list") {
    const args = JSON.parse(rawArgs || "{}") as Partial<Gift>;
    if (!args.person || !args.gift) return JSON.stringify({ ok: false, error: "person and gift are required" });
    const gifts = readGifts();
    gifts.push({ person: args.person, gift: args.gift, added: new Date().toISOString() });
    mkdirSync("data", { recursive: true });
    writeFileSync(GIFTS_PATH, JSON.stringify(gifts, null, 2));
    return JSON.stringify({ ok: true, count: gifts.length, list: gifts.map((g) => `${g.person}: ${g.gift}`) });
  }
  if (name === "set_reminder") {
    const args = JSON.parse(rawArgs || "{}") as Partial<Reminder>;
    if (!args.task || !args.date) return JSON.stringify({ ok: false, error: "task and date are required" });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(args.date)) return JSON.stringify({ ok: false, error: "date must be YYYY-MM-DD" });
    const reminders = readReminders();
    reminders.push({ task: args.task, date: args.date, reason: args.reason, added: new Date().toISOString() });
    reminders.sort((a, b) => a.date.localeCompare(b.date));
    mkdirSync("data", { recursive: true });
    writeFileSync(REMINDERS_PATH, JSON.stringify(reminders, null, 2));
    return JSON.stringify({ ok: true, count: reminders.length, list: reminders.map((r) => `${r.date}: ${r.task}`) });
  }
  return JSON.stringify({ ok: false, error: `unknown tool ${name}` });
}

const config = loadConfig();
const client = createClient(config);
const messages: OpenAI.ChatCompletionMessageParam[] = [
  { role: "system", content: `${systemMessage(config)} You can keep a gift list with the add_to_gift_list tool and save dated reminders with the set_reminder tool. Today is ${new Date().toLocaleDateString("en-CA")}.` },
];

async function turn(text: string): Promise<void> {
  messages.push({ role: "user", content: text });
  logTurn("user", text);
  // The model may call tools a few times before it answers in words.
  for (let step = 0; step < 5; step++) {
    const res = await client.chat.completions.create({ model: MODEL, messages, tools });
    const msg = res.choices[0]?.message;
    if (!msg) return;
    messages.push(msg);
    const calls = msg.tool_calls ?? [];
    if (!calls.length) {
      const reply = msg.content ?? "";
      console.log(`${config.name}: ${reply}\n`);
      logTurn("assistant", reply);
      return;
    }
    for (const call of calls) {
      if (call.type !== "function") continue;
      const result = runTool(call.function.name, call.function.arguments);
      console.log(`  [tool] ${call.function.name}(${call.function.arguments}) -> ${result}`);
      messages.push({ role: "tool", tool_call_id: call.id, content: result });
    }
  }
}

const once = process.argv.slice(2).join(" ").trim();
if (once) {
  await turn(once);
} else {
  console.log(`Ask ${config.name} to add something to your gift list. Type /exit to stop.`);
  console.log(`Try: Add a scarf for my sister to the gift list.\n`);
  const rl = createInterface({ input: stdin, output: stdout });
  while (true) {
    let text: string;
    try {
      text = (await rl.question("You: ")).trim();
    } catch {
      break;
    }
    if (!text) continue;
    if (text === "/exit" || text === "/quit") break;
    try {
      await turn(text);
    } catch (err) {
      console.error(`[error] ${(err as Error).message}`);
    }
  }
  rl.close();
}

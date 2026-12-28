import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { TaskHold } from "../../shared/protocol";
import { appDayKey } from "../timezone";

export const QUOTA_MESSAGE = "智能体额度已用完，请等待额度恢复或充值后重试。";
export class TaskLimit extends Error {
  constructor(
    readonly kind: TaskHold["kind"],
    readonly day = appDayKey(),
  ) {
    super(
      kind === "quota"
        ? QUOTA_MESSAGE
        : "今日自动任务预算不足，本次任务尚未完成。可以只为这项任务放开今日限额，继续完成它。",
    );
  }
}

export class QuestBudget {
  constructor(private db: Database.Database) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS quest_settings (id INTEGER PRIMARY KEY CHECK(id=1), cap INTEGER NOT NULL); INSERT OR IGNORE INTO quest_settings VALUES (1,5000000); CREATE TABLE IF NOT EXISTS quest_spend (day TEXT PRIMARY KEY, amount INTEGER NOT NULL)",
    );
    db.exec(`
      CREATE TABLE IF NOT EXISTS quest_budget_days(day TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS quest_budget_grants(day TEXT, scope TEXT, PRIMARY KEY(day,scope));
      CREATE TABLE IF NOT EXISTS quest_holds(scope TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL);
    `);
  }
  locked(day = appDayKey()) {
    return !!this.db.prepare("SELECT 1 FROM quest_budget_days WHERE day=?").get(day);
  }
  check(scope: string, day = appDayKey()) {
    if (
      this.locked(day) &&
      !this.db.prepare("SELECT 1 FROM quest_budget_grants WHERE day=? AND scope=?").get(day, scope)
    )
      throw new TaskLimit("budget", day);
  }
  hold(scope: string, day = appDayKey()): TaskHold | undefined {
    const row = this.db.prepare("SELECT token,kind FROM quest_holds WHERE scope=?").get(scope) as
      | Pick<TaskHold, "token" | "kind">
      | undefined;
    if (!row) return;
    const overBudget = row.kind === "budget" && this.locked(day);
    return {
      kind: row.kind,
      overBudget,
      token: row.token + "/" + day + "/" + Number(overBudget),
      message:
        row.kind === "budget" && !overBudget
          ? "本次任务因之前的每日预算暂停，可按今天的预算继续。"
          : new TaskLimit(row.kind).message,
    };
  }
  park(scope: string, error: TaskLimit) {
    return !!this.db
      .prepare("INSERT OR IGNORE INTO quest_holds(scope,token,day,kind) VALUES(?,?,?,?)")
      .run(scope, randomUUID(), error.day, error.kind).changes;
  }
  resume(scope: string, token: string, day = appDayKey()) {
    this.db
      .transaction(() => {
        const pending = this.hold(scope, day);
        if (!pending || pending.token !== token) throw new Error("这项任务的暂停状态已变化，请刷新");
        this.db.prepare("DELETE FROM quest_holds WHERE scope=?").run(scope);
        if (pending.overBudget)
          this.db.prepare("INSERT OR IGNORE INTO quest_budget_grants VALUES (?,?)").run(day, scope);
      })
      .immediate();
  }
  finish(scope: string) {
    this.db.prepare("DELETE FROM quest_holds WHERE scope=?").run(scope);
    this.db.prepare("DELETE FROM quest_budget_grants WHERE scope=?").run(scope);
  }
  get limit(): number {
    return (this.db.prepare("SELECT cap FROM quest_settings").pluck().get() as number) / 1e6;
  }
  setLimit(yuan: number): void {
    if (!Number.isFinite(yuan) || yuan < 0 || !Number.isSafeInteger(Math.round(yuan * 1e6)))
      throw new Error("每日预算须是非负金额");
    this.db.prepare("UPDATE quest_settings SET cap=?").run(Math.round(yuan * 1e6));
  }
  used(day = appDayKey()): number {
    return Number(this.db.prepare("SELECT amount FROM quest_spend WHERE day=?").pluck().get(day) ?? 0) / 1e6;
  }
  reserve(inputBytes: number, maxOutput: number, day = appDayKey(), scope = "") {
    const hold = 2 * (inputBytes + 512) + 8 * maxOutput;
    const reserved = this.db
      .transaction(() => {
        const granted = this.db
          .prepare("SELECT 1 FROM quest_budget_grants WHERE day=? AND scope=?")
          .get(day, scope);
        if (
          !granted &&
          (this.locked(day) || Math.round(this.used(day) * 1e6) + hold > Math.round(this.limit * 1e6))
        ) {
          this.db.prepare("INSERT OR IGNORE INTO quest_budget_days VALUES (?)").run(day);
          return false;
        }
        this.db
          .prepare(
            "INSERT INTO quest_spend VALUES (?,?) ON CONFLICT(day) DO UPDATE SET amount=amount+excluded.amount",
          )
          .run(day, hold);
        return true;
      })
      .immediate();
    if (!reserved) throw new TaskLimit("budget", day);
    let settled = false;
    return (input: number, output: number) => {
      if (settled || !Number.isSafeInteger(input) || !Number.isSafeInteger(output) || input < 0 || output < 0)
        return;
      this.db
        .prepare("UPDATE quest_spend SET amount=amount+? WHERE day=?")
        .run(2 * input + 8 * output - hold, day);
      settled = true;
    };
  }
}

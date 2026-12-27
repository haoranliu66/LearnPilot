"use client";

import { ArrowRight, Calculator, Check, RefreshCw } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import s from "./student.module.css";

const prefix = "/api/learnpilot/v1";
type Row = { x: number; y: number };
const messages: Record<string, string> = {
  timeout: "计算超时。参数已保留，可以重试。",
  cancelled: "已取消计算，参数已保留。",
  incompatible_version: "计算服务版本不兼容。请重启配套服务后重试。",
  invalid_request: "请检查输入的数值和范围。",
  unavailable: "暂时无法生成数表。你可以继续阅读，稍后重试。",
};
async function send(path: string, signal: AbortSignal, body?: unknown) {
  const response = await fetch(prefix + path, {
    method: body ? "POST" : "GET",
    signal,
    cache: "no-store",
    headers: { "Content-Type": "application/json", "X-Learning-Version": "1" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.code || "unavailable");
  if (data.version !== "1") throw new Error("incompatible_version");
  return data;
}

export default function SampleTable({
  ask,
  sample,
  page,
}: {
  ask: () => void;
  sample: boolean;
  page: number;
}) {
  const [values, setValues] = useState(["-2", "4", "0, 2"]);
  const [status, setStatus] = useState<
    "checking" | "ready" | "busy" | "failed"
  >("checking");
  const [error, setError] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const session = useRef("");
  const operation = useRef("");
  const pending = useRef<AbortController | null>(null);

  const run = useCallback(async (check: boolean, params?: number[]) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const timeout = window.setTimeout(() => controller.abort("timeout"), 6000);
    setError("");
    setStatus(check ? "checking" : "busy");
    const signal = controller.signal;
    try {
      const health = await send("/health/ready", signal);
      if (!health.capabilities?.includes("linear.sample"))
        throw new Error("incompatible_version");
      if (params) {
        if (!session.current)
          session.current = (await send("/session", signal, {})).session_id;
        const [k, b, ...xs] = params;
        const data = await send("/guide/next", signal, {
          session_id: session.current,
          operation_id: operation.current,
          linear: { k, b, xs },
        });
        const event = data.event;
        if (
          event?.type !== "result" ||
          event.metadata?.operation_id !== operation.current ||
          event.session_id !== session.current ||
          event.metadata.points?.length !== xs.length ||
          !event.metadata.points.every(
            (p: Row, i: number) => p.x === xs[i] && Number.isFinite(p.y),
          )
        ) {
          throw new Error("invalid_response");
        }
        if (controller === pending.current) setRows(event.metadata.points);
      }
      if (controller === pending.current) setStatus("ready");
    } catch (e) {
      if (controller !== pending.current) return;
      const code = signal.aborted
        ? signal.reason
        : e instanceof Error
          ? e.message
          : "unavailable";
      if (code === "unknown_session") session.current = "";
      setError(messages[code] || messages.unavailable);
      setStatus("failed");
    } finally {
      clearTimeout(timeout);
    }
  }, []);

  useEffect(() => {
    void run(true);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [run]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const raw = [values[0], values[1], ...values[2].split(/[,，]/)];
    const nums = raw.map((v) => Number(v.trim().replace("−", "-")));
    if (
      raw.length > 66 ||
      raw.some(
        (v, i) =>
          !v.trim() || !Number.isFinite(nums[i]) || Math.abs(nums[i]) > 1e6,
      )
    ) {
      setError("每个数的绝对值不超过 100 万，最多填 64 个 x 值，用逗号分隔。");
      return;
    }
    if (!operation.current || status !== "failed")
      operation.current = crypto.randomUUID().replaceAll("-", "");
    setRows([]);
    void run(false, nums);
  }
  const busy = status === "busy";
  return (
    <div className={s.panel}>
      <span className={s.meta}>
        {sample
          ? "自编样章 · PDF 第 " + page + " 页"
          : "独立示例 · 未读取本地文件"}
      </span>
      <h2>
        {sample && page === 2 ? "把数对标在坐标轴上" : "先猜一猜，y 怎样变化？"}
      </h2>
      <p>
        {sample && page === 2
          ? "横坐标在前，纵坐标在后。用数表里的点，检查哪一个落在横轴上。"
          : "先看 x 的系数，判断变化方向。再把两行的结果和自己的计算对一对。"}
      </p>
      <form className={s.form} onSubmit={submit}>
        <div className={s.formula}>
          <span>y = kx + b</span>
          <span>一次函数</span>
        </div>
        <div className={s.fields}>
          {["系数 k", "常数 b", "取值 x"].map((label, i) => (
            <label key={label}>
              {label}
              <input
                value={values[i]}
                disabled={busy}
                inputMode={i === 2 ? "text" : "decimal"}
                maxLength={i === 2 ? 600 : 25}
                onChange={(e) => {
                  setValues(
                    values.map((value, index) =>
                      index === i ? e.target.value : value,
                    ),
                  );
                  setRows([]);
                  setError("");
                  operation.current = "";
                }}
              />
            </label>
          ))}
        </div>
        {busy ? (
          <button
            type="button"
            className={s.primary}
            onClick={() => pending.current?.abort("cancelled")}
          >
            取消计算
          </button>
        ) : (
          <button className={s.primary} disabled={status === "checking"}>
            {status === "failed" ? (
              <RefreshCw size={16} />
            ) : (
              <Calculator size={17} />
            )}
            {status === "checking"
              ? "正在检查服务…"
              : status === "failed"
                ? "重试"
                : rows.length
                  ? "重新计算"
                  : "生成数表"}
          </button>
        )}
        {error && <p role="alert">{error}</p>}
      </form>
      {!!rows.length && (
        <section className={s.result} aria-live="polite">
          <div className={s.line}>
            <strong>函数数表</strong>
            <span>
              <Check size={14} />
              本机计算
            </span>
          </div>
          <table aria-label="函数数表">
            <thead>
              <tr>
                <th>x</th>
                <th>y</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ x, y }, i) => (
                <tr key={i}>
                  <td>{x}</td>
                  <td>{y}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <button className={s.ask} onClick={ask}>
        带着这一步去答疑 <ArrowRight size={16} />
      </button>
      <small>离线数值计算 · 不调用模型，不计分</small>
    </div>
  );
}

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import SampleTable from "@/components/learnpilot/SampleTable";

const ok = (data: object, status = 200) =>
  Response.json({ version: "1", ...data }, { status });
const health = () => ok({ capabilities: ["linear.sample"] });
const mount = () => render(<SampleTable ask={() => {}} sample page={1} />);

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps inputs and retries the same operation after timeout", async () => {
  const attempts: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/health/ready")) return health();
    if (url.endsWith("/session")) return ok({ session_id: "test" });
    const { operation_id, session_id } = JSON.parse(String(init.body));
    attempts.push(operation_id);
    if (attempts.length === 1) return ok({ error: { code: "timeout" } }, 504);
    return ok({
      event: {
        type: "result",
        session_id,
        metadata: {
          operation_id,
          points: [
            { x: 0, y: 1 },
            { x: 2, y: -3 },
          ],
        },
      },
    });
  });
  mount();
  fireEvent.change(screen.getByLabelText("常数 b"), { target: { value: "1" } });
  fireEvent.click(await screen.findByText("生成数表"));
  expect(await screen.findByRole("alert")).toHaveTextContent("超时");
  expect(screen.getByLabelText("常数 b")).toHaveValue("1");
  expect(screen.queryByRole("table")).toBeNull();
  fireEvent.click(screen.getByText("重试"));
  expect(await screen.findByRole("table")).toHaveTextContent("-3");
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toMatch(/^[0-9a-f]{32}$/);
  expect(attempts[0]).toBe(attempts[1]);
});

it("does not offer a result when the dependency version differs", async () => {
  const fetcher = vi.fn(async () => ok({ version: "2" }));
  vi.stubGlobal("fetch", fetcher);
  mount();
  expect(await screen.findByRole("alert")).toHaveTextContent("不兼容");
  expect(screen.queryByRole("table")).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("aborts the in-flight request without replacing the input", async () => {
  let cancelled = false;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/health/ready")) return health();
    if (url.endsWith("/session")) return ok({ session_id: "test" });
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => {
        cancelled = true;
        reject(new Error("cancelled"));
      });
    });
  });
  mount();
  fireEvent.click(await screen.findByText("生成数表"));
  fireEvent.click(await screen.findByText("取消计算"));
  expect(await screen.findByRole("alert")).toHaveTextContent("已取消");
  expect(cancelled).toBe(true);
  expect(screen.getByLabelText("取值 x")).toHaveValue("0, 2");
});

"use client";

import dynamic from "next/dynamic";
import {
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  FileText,
  FolderOpen,
  MessageCircleQuestion,
  PanelRightClose,
  PanelRightOpen,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { JumpRequest } from "@/components/reading/PdfDocumentView";
import SampleTable from "./SampleTable";
import s from "./student.module.css";

const Reader = dynamic(
  () =>
    import("@/components/reading/workspace/ReadingWorkspace").then(
      (m) => m.StudentReadingWorkspace,
    ),
  { ssr: false },
);
const example = {
  id: "linear",
  title: "一次函数 · 从数表读变化",
  url: "/learnpilot/linear.pdf",
  revision: "s01-1",
};

export default function StudentWorkspace() {
  const [help, setHelp] = useState(false);
  const [draft, setDraft] = useState("");
  const [docked, setDocked] = useState(false);
  const [side, setSide] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const [book, setBook] = useState(example);
  const [count, setCount] = useState(0);
  const [page, setPage] = useState(1);
  const [jump, setJump] = useState<JumpRequest | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const open = docked ? side : drawer;
  const show = docked ? setSide : setDrawer;

  useEffect(() => {
    const query = window.matchMedia("(min-width: 960px)");
    const resize = () => {
      setDocked(query.matches);
      setDrawer(false);
    };
    resize();
    query.addEventListener("change", resize);
    return () => query.removeEventListener("change", resize);
  }, []);
  useEffect(() => {
    if (drawer) close.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (drawer && e.key === "Escape") {
        setDrawer(false);
        toggle.current?.focus();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [drawer]);
  useEffect(
    () => () => {
      if (book.url.startsWith("blob:")) URL.revokeObjectURL(book.url);
    },
    [book],
  );

  const localPdf = useMemo(
    () => ({
      url: book.url,
      onOpen: setCount,
      onViewport(pdf_page: number, scroll_fraction: number, zoom: number) {
        setPage(pdf_page);
        // In-page event only. Never transmit file names, selections or book contents.
        window.dispatchEvent(
          new CustomEvent("learnpilot:viewport", {
            detail: {
              material_id: book.id,
              revision: book.revision,
              pdf_page,
              scroll_fraction,
              zoom,
              selection_revision: 0,
            },
          }),
        );
      },
    }),
    [book],
  );

  function select(next: typeof example) {
    setBook(next);
    setPage(1);
    setCount(0);
    setJump(null);
  }
  function ask() {
    setDrawer(false);
    setHelp(true);
  }
  const toolbar = (
    <div className={s.toolbar}>
      <div className={s.file}>
        <FileText size={17} />
        <strong title={book.title}>{book.title}</strong>
        {book === example && <span>自编</span>}
      </div>
      <div className={s.pages}>
        <button
          aria-label="上一页"
          disabled={page <= 1}
          onClick={() => setJump({ locator: page - 1, nonce: Date.now() })}
        >
          <ChevronLeft size={18} />
        </button>
        <output aria-label="PDF 页序">
          {page} / {count || "…"}
        </output>
        <button
          aria-label="下一页"
          disabled={page >= count}
          onClick={() => setJump({ locator: page + 1, nonce: Date.now() })}
        >
          <ChevronRight size={18} />
        </button>
      </div>
      <div className={s.actions}>
        <input
          hidden
          ref={input}
          type="file"
          accept="application/pdf,.pdf"
          onChange={(e) => {
            const pdf = e.target.files?.[0];
            if (!pdf) return;
            select({
              id: crypto.randomUUID(),
              revision: crypto.randomUUID(),
              title: pdf.name,
              url: URL.createObjectURL(pdf),
            });
            e.target.value = "";
          }}
        />
        {book !== example && (
          <button onClick={() => select(example)}>回到样章</button>
        )}
        <button
          title="只在本机打开，不上传文件"
          onClick={() => input.current?.click()}
        >
          <FolderOpen size={16} />
          打开 PDF
        </button>
        {!open && (
          <button
            ref={toggle}
            aria-label="展开导学助手"
            onClick={() => show(true)}
          >
            <PanelRightOpen size={18} />
            <span>导学助手</span>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <main className={s.app}>
      <header className={s.nav}>
        <div className={s.brand}>
          <BookOpen size={24} strokeWidth={2.5} />
          <span>LearnPilot</span>
        </div>
        <nav aria-label="学习入口">
          <button aria-pressed={!help} onClick={() => setHelp(false)}>
            <BookOpen size={18} />
            按教材导学
          </button>
          <button aria-pressed={help} onClick={ask}>
            <MessageCircleQuestion size={18} />
            错题答疑
          </button>
        </nav>
        <span className={s.privacy}>本机阅读 · PDF 不上传</span>
      </header>
      <div
        className={s.workspace}
        style={{ visibility: help ? "hidden" : "visible" }}
        inert={help}
      >
        <Reader
          localPdf={localPdf}
          materialId={book.id}
          count={count}
          jump={jump}
          docked={docked}
          open={open}
          onClose={() => show(false)}
          toolbar={toolbar}
          head={
            <div className={s.head}>
              <Sparkles size={19} />
              <strong>导学助手</strong>
              <button
                ref={close}
                aria-label="收起导学助手"
                onClick={() => show(false)}
              >
                <PanelRightClose size={19} />
              </button>
            </div>
          }
          companion={
            <SampleTable ask={ask} sample={book === example} page={page} />
          }
        />
      </div>
      {help && (
        <section className={s.help}>
          <div>
            <button onClick={() => setHelp(false)}>
              <ArrowLeft size={16} />
              回到原页 · PDF 第 {page} 页
            </button>
            <h1>你卡在哪一步？</h1>
            <p>写下题目和已经试过的步骤，标出最不确定的一行。</p>
            <label htmlFor="draft">题目和我的思路</label>
            <textarea
              id="draft"
              autoFocus
              value={draft}
              maxLength={4000}
              placeholder="例如，我把 x 代入以后，不确定负号该怎么处理。"
              onChange={(e) => setDraft(e.target.value)}
            />
            <div className={s.line}>
              <span>仅在本页保留草稿，暂不发送或判分。</span>
              <span>{draft.length} / 4000</span>
            </div>
            <button className={s.primary} onClick={() => setHelp(false)}>
              <BookOpen size={17} />
              保留草稿，返回教材
            </button>
          </div>
        </section>
      )}
    </main>
  );
}

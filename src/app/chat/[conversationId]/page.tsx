'use client';

import { useEffect, useRef, useState } from "react";

interface ChatMessage {
  role: "customer" | "agent" | "system";
  text: string;
  timestamp: string;
}

interface ConversationResponse {
  success: boolean;
  awb: string;
  state: string;
  messages: ChatMessage[];
  human_takeover: boolean;
  structured_outcome: {
    outcome: string | null;
  };
  error?: string;
}

export default function ChatPage({ params }: { params: Promise<{ conversationId: string }> }) {
  const [conversationId, setConversationId] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [awb, setAwb] = useState("");
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [humanTakeover, setHumanTakeover] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void params.then(({ conversationId: id }) => {
      setConversationId(id);

      async function load() {
        try {
          const response = await fetch(`/api/eval/conversations/${id}/messages`);
          const body = await response.json() as ConversationResponse;
          if (!response.ok || !body.success) throw new Error(body.error ?? "Unable to load conversation");
          setMessages(body.messages ?? []);
          setAwb(body.awb ?? "");
          setOutcome(body.structured_outcome?.outcome ?? null);
          setHumanTakeover(body.human_takeover ?? false);
        } catch (loadError) {
          setError(loadError instanceof Error ? loadError.message : "Unable to load conversation");
        } finally {
          setLoading(false);
        }
      }

      void load();
    });
  }, [params]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  async function sendMessage() {
    const trimmed = text.trim();
    if (!trimmed || sending) return;

    setSending(true);
    setError(null);
    setMessages((current) => [...current, { role: "customer", text: trimmed, timestamp: new Date().toISOString() }]);
    setText("");

    try {
      const response = await fetch(`/api/eval/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: trimmed, message_id: crypto.randomUUID() }),
      });
      const body = await response.json() as {
        success: boolean;
        agent_reply?: string;
        replies?: string[];
        structured_outcome?: { outcome: string | null };
        human_takeover?: boolean;
        error?: string;
      };

      if (!response.ok || !body.success) throw new Error(body.error ?? "Unable to send message");
      const reply = body.agent_reply ?? body.replies?.[0] ?? "";
      if (reply) {
        setMessages((current) => [...current, { role: "agent", text: reply, timestamp: new Date().toISOString() }]);
      }
      setOutcome(body.structured_outcome?.outcome ?? null);
      setHumanTakeover(body.human_takeover ?? false);
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : "Unable to send message");
    } finally {
      setSending(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-100">
      <div className="mx-auto flex h-screen max-w-2xl flex-col bg-white shadow-xl">
        <header className="flex items-center gap-3 border-b border-slate-200 px-4 py-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-600 text-sm font-bold text-white">DR</div>
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-bold text-slate-950">Dellivery AI Rescue</h1>
            <p className="truncate text-xs text-slate-500">Shipment {awb || "Loading…"}</p>
          </div>
          {humanTakeover && <span className="rounded-full bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-700">Human takeover</span>}
        </header>

        {outcome && (
          <div className="border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-semibold text-emerald-700">
            Resolution: {outcome.replaceAll("_", " ")}
          </div>
        )}

        <section className="flex-1 overflow-y-auto px-4 py-5">
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm text-slate-500">Loading conversation…</div>
          ) : (
            <div className="space-y-3">
              {messages.map((message, index) => (
                <div key={`${message.timestamp}-${index}`} className={`flex ${message.role === "customer" ? "justify-end" : "justify-start"}`}>
                  <div className={`max-w-[82%] rounded-2xl px-4 py-2.5 text-sm leading-6 ${message.role === "customer" ? "rounded-br-md bg-blue-600 text-white" : "rounded-bl-md bg-slate-100 text-slate-900"}`}>
                    {message.text}
                  </div>
                </div>
              ))}
              {sending && <div className="flex justify-start"><div className="rounded-2xl rounded-bl-md bg-slate-100 px-4 py-3 text-sm text-slate-500">Typing…</div></div>}
              {error && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
              <div ref={bottomRef} />
            </div>
          )}
        </section>

        <footer className="border-t border-slate-200 bg-slate-50 p-3">
          <div className="flex gap-2">
            <input
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") void sendMessage(); }}
              placeholder="Type a message"
              className="h-11 flex-1 rounded-full border-2 border-slate-400 bg-white px-4 text-sm font-medium text-slate-950 placeholder:text-slate-500 caret-blue-700 outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-100"
              aria-label="Message"
              disabled={sending}
            />
            <button type="button" onClick={() => void sendMessage()} disabled={sending || !text.trim()} className="h-11 rounded-full bg-slate-900 px-5 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600">
              Send
            </button>
          </div>
        </footer>
      </div>
    </main>
  );
}

'use client';

import { useEffect, useMemo, useRef, useState } from "react";
import type { NdrRecord } from "@/lib/tms";

interface DashboardConversation {
  conversationId: string;
  state: string;
  humanTakeover: boolean;
  structuredOutcome: {
    outcome: string | null;
  };
}

interface NdrApiResponse {
  success: boolean;
  data: NdrRecord[];
  pagination: {
    page: number;
    per_page: number;
    total: number;
    next_page: number | null;
  };
}

function formatReason(reason: string) {
  return reason
    .split("_")
    .map((part) => part.charAt(0) + part.slice(1).toLowerCase())
    .join(" ");
}

function maskPhone(phone: string | null) {
  if (!phone) return "Not available";
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 4) return "••••";
  return `•••• ••${digits.slice(-4)}`;
}

function formatCurrency(amount: number) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(amount);
}

export default function NdrDashboard() {
  const [records, setRecords] = useState<NdrRecord[]>([]);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({
    page: 1,
    perPage: 50,
    total: 0,
    nextPage: null as number | null,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [brand, setBrand] = useState("");
  const [reason, setReason] = useState("");
  const [paymentMode, setPaymentMode] = useState("");
  const [selected, setSelected] = useState<NdrRecord | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const [conversation, setConversation] = useState<DashboardConversation | null>(null);
  const [conversationLoading, setConversationLoading] = useState(false);
  const [conversationError, setConversationError] = useState<string | null>(null);
  const conversationActionLock = useRef(false);

  useEffect(() => {
    const controller = new AbortController();

    async function loadRecords() {
      setLoading(true);
      setError(null);

      try {
        const response = await fetch(`/api/ndr?page=${page}&per_page=50&status=all`, {
          signal: controller.signal,
        });
        const body = (await response.json()) as Partial<NdrApiResponse> & { error?: string };

        if (!response.ok || !body.success) {
          throw new Error(body.error ?? "Unable to load NDR shipments");
        }

        setRecords(body.data ?? []);
        setPagination({
          page: body.pagination?.page ?? page,
          perPage: body.pagination?.per_page ?? 50,
          total: body.pagination?.total ?? 0,
          nextPage: body.pagination?.next_page ?? null,
        });
      } catch (loadError) {
        if (loadError instanceof DOMException && loadError.name === "AbortError") return;
        setError(loadError instanceof Error ? loadError.message : "Unable to load NDR shipments");
        setRecords([]);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void loadRecords();
    return () => controller.abort();
  }, [page, retryKey]);

  const brands = useMemo(() => [...new Set(records.map((record) => record.brand).filter(Boolean))].sort(), [records]);
  const reasons = useMemo(() => [...new Set(records.map((record) => record.reason_code).filter(Boolean))].sort(), [records]);
  const paymentModes = useMemo(() => [...new Set(records.map((record) => record.payment_mode).filter(Boolean))].sort(), [records]);

  const filteredRecords = useMemo(() => {
    const query = search.trim().toLowerCase();
    return records.filter((record) => {
      if (query && !record.awb.toLowerCase().includes(query)) return false;
      if (brand && record.brand !== brand) return false;
      if (reason && record.reason_code !== reason) return false;
      if (paymentMode && record.payment_mode !== paymentMode) return false;
      return true;
    });
  }, [records, search, brand, reason, paymentMode]);

  const kpis = [
    { label: "Total NDR shipments", value: pagination.total.toLocaleString("en-IN") },
    { label: "Customer contacted", value: "0" },
    { label: "Resolved shipments", value: "0" },
    { label: "Rescue percentage", value: "N/A" },
  ];

  useEffect(() => {
    if (!selected) {
      setConversation(null);
      setConversationError(null);
      return;
    }

    const awb = selected.awb;
    const controller = new AbortController();
    async function loadConversation() {
      setConversationLoading(true);
      setConversationError(null);
      setConversation(null);

      try {
        const response = await fetch(`/api/dashboard/conversations?awb=${encodeURIComponent(awb)}`, {
          signal: controller.signal,
        });
        const body = await response.json() as {
          success: boolean;
          exists: boolean;
          conversation?: DashboardConversation;
          error?: string;
        };

        if (!response.ok || !body.success) {
          throw new Error(body.error ?? "Unable to load conversation status");
        }

        setConversation(body.exists ? body.conversation ?? null : null);
      } catch (loadError) {
        if (loadError instanceof DOMException && loadError.name === "AbortError") return;
        setConversationError(loadError instanceof Error ? loadError.message : "Unable to load conversation status");
      } finally {
        if (!controller.signal.aborted) setConversationLoading(false);
      }
    }

    void loadConversation();
    return () => controller.abort();
  }, [selected]);

  async function openConversation() {
    if (!selected || conversationActionLock.current) return;

    if (conversation) {
      window.location.href = `/chat/${conversation.conversationId}`;
      return;
    }

    conversationActionLock.current = true;
    setConversationLoading(true);
    setConversationError(null);

    try {
      const response = await fetch("/api/dashboard/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ awb: selected.awb }),
      });
      const body = await response.json() as {
        success: boolean;
        conversationId?: string;
        state?: string;
        humanTakeover?: boolean;
        structuredOutcome?: { outcome: string | null };
        error?: string;
      };

      if (!response.ok || !body.success || !body.conversationId) {
        throw new Error(body.error ?? "Unable to start conversation");
      }

      setConversation({
        conversationId: body.conversationId,
        state: body.state ?? "STARTED",
        humanTakeover: body.humanTakeover ?? false,
        structuredOutcome: body.structuredOutcome ?? { outcome: null },
      });
      window.location.href = `/chat/${body.conversationId}`;
    } catch (startError) {
      setConversationError(startError instanceof Error ? startError.message : "Unable to start conversation");
    } finally {
      conversationActionLock.current = false;
      setConversationLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between px-4 py-4 sm:px-6 lg:px-8">
          <div>
            <p className="text-lg font-bold text-slate-950">Dellivery AI Rescue</p>
            <p className="mt-0.5 text-sm text-slate-500">Operations Console</p>
          </div>
          <div className="flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700">
            <span className="h-2 w-2 rounded-full bg-emerald-500" /> Live TMS
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
        <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="Shipment metrics">
          {kpis.map((kpi) => (
            <div key={kpi.label} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <p className="text-sm font-medium text-slate-500">{kpi.label}</p>
              <p className="mt-2 text-3xl font-bold text-slate-950">{kpi.value}</p>
            </div>
          ))}
        </section>

        <section className="mt-6 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-200 px-4 py-4 sm:px-5">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <h1 className="text-lg font-bold text-slate-950">NDR Shipments</h1>
                <p className="mt-1 text-sm text-slate-500">Open delivery failures requiring attention</p>
              </div>

              <div className="grid gap-2 sm:grid-cols-2 lg:flex">
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search by AWB"
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 lg:w-44"
                  aria-label="Search by AWB"
                />
                <select value={brand} onChange={(event) => setBrand(event.target.value)} className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm outline-none focus:border-blue-600" aria-label="Filter by brand">
                  <option value="">All brands</option>
                  {brands.map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
                <select value={reason} onChange={(event) => setReason(event.target.value)} className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm outline-none focus:border-blue-600" aria-label="Filter by NDR reason">
                  <option value="">All reasons</option>
                  {reasons.map((value) => <option key={value} value={value}>{formatReason(value)}</option>)}
                </select>
                <select value={paymentMode} onChange={(event) => setPaymentMode(event.target.value)} className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm outline-none focus:border-blue-600" aria-label="Filter by payment mode">
                  <option value="">All payments</option>
                  {paymentModes.map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
              </div>
            </div>
          </div>

          {loading ? (
            <div className="px-5 py-16 text-center">
              <div className="mx-auto h-7 w-7 animate-spin rounded-full border-2 border-slate-200 border-t-blue-600" />
              <p className="mt-3 text-sm text-slate-500">Loading shipments…</p>
            </div>
          ) : error ? (
            <div className="px-5 py-16 text-center">
              <p className="font-semibold text-slate-900">Unable to load shipments</p>
              <p className="mt-1 text-sm text-slate-500">{error}</p>
              <button type="button" onClick={() => setRetryKey((current) => current + 1)} className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">Try again</button>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[900px] text-left text-sm">
                  <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-5 py-3 font-semibold">AWB</th>
                      <th className="px-5 py-3 font-semibold">Brand</th>
                      <th className="px-5 py-3 font-semibold">NDR reason</th>
                      <th className="px-5 py-3 font-semibold">Payment mode</th>
                      <th className="px-5 py-3 font-semibold">COD amount</th>
                      <th className="px-5 py-3 font-semibold">Attempt</th>
                      <th className="px-5 py-3 font-semibold">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredRecords.map((record) => (
                      <tr key={record.ndr_id} className="hover:bg-blue-50/40">
                        <td className="px-5 py-4"><button type="button" onClick={() => setSelected(record)} className="font-semibold text-blue-700 hover:text-blue-900 hover:underline">{record.awb}</button></td>
                        <td className="px-5 py-4 text-slate-700">{record.brand}</td>
                        <td className="px-5 py-4 text-slate-700">{formatReason(record.reason_code)}</td>
                        <td className="px-5 py-4 text-slate-700">{record.payment_mode}</td>
                        <td className="px-5 py-4 font-medium text-slate-700">{formatCurrency(record.cod_amount)}</td>
                        <td className="px-5 py-4 text-slate-700">{record.attempt_no}</td>
                        <td className="px-5 py-4"><span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700">{record.status ?? "Open"}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {filteredRecords.length === 0 && (
                <div className="px-5 py-12 text-center text-sm text-slate-500">No shipments match the selected filters.</div>
              )}

              <div className="flex flex-col gap-3 border-t border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-slate-500">Page {pagination.page} · {pagination.total.toLocaleString("en-IN")} total records</p>
                <div className="flex gap-2">
                  <button type="button" disabled={pagination.page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 disabled:cursor-not-allowed disabled:opacity-40">Previous</button>
                  <button type="button" disabled={pagination.nextPage === null} onClick={() => pagination.nextPage && setPage(pagination.nextPage)} className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40">Next</button>
                </div>
              </div>
            </>
          )}
        </section>
      </main>

      {selected && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/30" role="dialog" aria-modal="true" aria-label="Shipment details">
          <button type="button" className="absolute inset-0 cursor-default" onClick={() => setSelected(null)} aria-label="Close shipment details" />
          <aside className="relative h-full w-full max-w-md overflow-y-auto bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between border-b border-slate-200 pb-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Shipment details</p>
                <h2 className="mt-1 text-xl font-bold text-slate-950">{selected.awb}</h2>
              </div>
              <button type="button" onClick={() => setSelected(null)} className="rounded-md border border-slate-300 px-2.5 py-1 text-lg leading-none text-slate-500 hover:bg-slate-50" aria-label="Close">×</button>
            </div>

            <dl className="mt-5 grid grid-cols-2 gap-4 text-sm">
              <div><dt className="text-slate-500">Brand</dt><dd className="mt-1 font-semibold">{selected.brand}</dd></div>
              <div><dt className="text-slate-500">Attempt</dt><dd className="mt-1 font-semibold">{selected.attempt_no}</dd></div>
              <div><dt className="text-slate-500">Payment mode</dt><dd className="mt-1 font-semibold">{selected.payment_mode}</dd></div>
              <div><dt className="text-slate-500">COD amount</dt><dd className="mt-1 font-semibold">{formatCurrency(selected.cod_amount)}</dd></div>
            </dl>

            <div className="mt-6 rounded-lg border border-slate-200 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Failure reason</p>
              <p className="mt-2 font-semibold text-slate-900">{formatReason(selected.reason_code)}</p>
              <p className="mt-2 text-sm leading-6 text-slate-600">{selected.courier_remark ?? "Not available"}</p>
            </div>

            <div className="mt-6">
              <h3 className="text-sm font-bold text-slate-950">Customer</h3>
              <dl className="mt-3 space-y-3 text-sm">
                <div><dt className="text-slate-500">Name</dt><dd className="mt-0.5 font-medium">{selected.customer?.name ?? "Not available"}</dd></div>
                <div><dt className="text-slate-500">Phone</dt><dd className="mt-0.5 font-medium">{maskPhone(selected.customer?.phone ?? null)}</dd></div>
                <div><dt className="text-slate-500">Address</dt><dd className="mt-0.5 leading-6 text-slate-700">{[selected.address?.line1, selected.address?.city, selected.address?.pincode].filter(Boolean).join(", ") || "Not available"}</dd></div>
              </dl>
            </div>

            <div className="mt-6 rounded-lg bg-slate-50 p-4">
              <p className="text-sm font-semibold text-slate-900">Conversation status</p>
              {conversationLoading ? (
                <p className="mt-1 text-sm text-slate-500">Checking conversation…</p>
              ) : conversationError ? (
                <p className="mt-1 text-sm text-red-600">{conversationError}</p>
              ) : (
                <p className="mt-1 text-sm text-slate-500">
                  {conversation
                    ? `${conversation.state.replaceAll("_", " ")} · ${conversation.humanTakeover ? "Human takeover" : "AI active"}`
                    : "Not Started"}
                </p>
              )}

              {conversation?.structuredOutcome?.outcome && (
                <p className="mt-2 text-sm font-semibold text-emerald-700">
                  Resolution: {conversation.structuredOutcome.outcome.replaceAll("_", " ")}
                </p>
              )}

              <button
                type="button"
                onClick={() => void openConversation()}
                disabled={conversationLoading}
                className="mt-3 w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {conversationLoading
                  ? "Checking…"
                  : conversation
                    ? "View Conversation"
                    : "Start AI Conversation"}
              </button>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}

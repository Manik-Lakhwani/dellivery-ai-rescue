import { NextResponse } from "next/server";
import { fetchNdrPage } from "@/lib/ndr";
import { getNdrEvents, TmsHttpError, type NdrRecord } from "@/lib/tms";

function parsePositiveInteger(value: string | null, defaultValue: number, maximum?: number): number | null {
  if (value === null) return defaultValue;
  if (!/^\d+$/.test(value)) return null;

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return null;
  if (maximum !== undefined && parsed > maximum) return null;
  return parsed;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const page = parsePositiveInteger(searchParams.get("page"), 1);
  const perPage = parsePositiveInteger(searchParams.get("per_page"), 50, 100);

  if (page === null || perPage === null) {
    return NextResponse.json(
      { success: false, error: "Invalid pagination parameters" },
      { status: 400 }
    );
  }

  const statusParam = searchParams.get("status") ?? "all";
  if (!(["open", "closed", "all"] as string[]).includes(statusParam)) {
    return NextResponse.json(
      { success: false, error: "Invalid status parameter" },
      { status: 400 }
    );
  }

  try {
    if (statusParam === "open" || statusParam === "closed") {
      const result = await fetchNdrPage(page, perPage, statusParam);
      return NextResponse.json({
        success: true,
        data: result.records,
        pagination: {
          page: result.page,
          per_page: result.perPage,
          total: result.total,
          next_page: result.nextPage,
        },
      });
    }

    const openFirst = await getNdrEvents(1, 50, "open");
    const closedFirst = await getNdrEvents(1, 50, "closed");
    const openTotal = openFirst.total ?? 0;
    const closedTotal = closedFirst.total ?? 0;
    const total = openTotal + closedTotal;
    const offset = (page - 1) * perPage;
    const records: NdrRecord[] = [];

    if (offset < openTotal) {
      const openPage = Math.floor(offset / 50) + 1;
      const openStart = offset % 50;
      const openResponse = openPage === 1
        ? openFirst
        : await getNdrEvents(openPage, 50, "open");

      records.push(...(openResponse.data ?? []).slice(openStart));

      let remaining = perPage - records.length;
      let nextOpenPage = openPage + 1;
      while (remaining > 0 && records.length < openTotal - offset) {
        const nextResponse = await getNdrEvents(nextOpenPage, 50, "open");
        const available = nextResponse.data ?? [];
        if (!available.length) break;
        records.push(...available.slice(0, remaining));
        remaining -= available.length;
        nextOpenPage += 1;
      }
    }

    if (records.length < perPage) {
      const closedOffset = Math.max(offset - openTotal, 0);
      const closedPage = Math.floor(closedOffset / 50) + 1;
      const closedStart = closedOffset % 50;
      const closedResponse = closedPage === 1
        ? closedFirst
        : await getNdrEvents(closedPage, 50, "closed");

      records.push(...(closedResponse.data ?? []).slice(closedStart, closedStart + (perPage - records.length)));

      let nextClosedPage = closedPage + 1;
      let remaining = perPage - records.length;
      while (remaining > 0) {
        const nextResponse = await getNdrEvents(nextClosedPage, 50, "closed");
        const available = nextResponse.data ?? [];
        if (!available.length) break;
        records.push(...available.slice(0, remaining));
        remaining -= available.length;
        nextClosedPage += 1;
      }
    }

    const pageRecords = records.slice(0, perPage);
    const nextPage = offset + pageRecords.length < total ? page + 1 : null;

    return NextResponse.json({
      success: true,
      data: pageRecords,
      pagination: {
        page,
        per_page: perPage,
        total,
        next_page: nextPage,
      },
    });
  } catch (error) {
    if (error instanceof TmsHttpError) {
      if (error.status === 404) {
        return NextResponse.json(
          { success: false, error: "No NDR records found" },
          { status: 404 }
        );
      }

      if (error.status === 401 || error.status === 403) {
        return NextResponse.json(
          { success: false, error: "The TMS service is unavailable" },
          { status: 502 }
        );
      }

      if (error.status === 429) {
        return NextResponse.json(
          { success: false, error: "The TMS service is busy. Please retry shortly." },
          { status: 503 }
        );
      }

      return NextResponse.json(
        { success: false, error: "The TMS service returned an error" },
        { status: 502 }
      );
    }

    console.error("NDR API request failed");
    return NextResponse.json(
      { success: false, error: "Unable to connect to the TMS service" },
      { status: 502 }
    );
  }
}

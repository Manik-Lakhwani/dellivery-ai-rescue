import { getNdrEvents, type NdrRecord, type NdrResponse } from "./tms";

export interface NdrPage {
  records: NdrRecord[];
  page: number;
  perPage: number;
  total: number;
  nextPage: number | null;
}

export async function fetchNdrPage(
  page = 1,
  perPage = 50,
  status: "open" | "closed" = "open"
): Promise<NdrPage> {
  const result: NdrResponse = await getNdrEvents(page, perPage, status);

  return {
    records: result.data ?? [],
    page: result.page ?? page,
    perPage: result.per_page ?? perPage,
    total: result.total ?? 0,
    nextPage: result.next_page ?? null,
  };
}

export async function fetchAllNdrEvents(): Promise<NdrRecord[]> {
  const allRecords: NdrRecord[] = [];
  let page = 1;
  let perPage = 50;
  let total = Infinity;

  while (allRecords.length < total) {
    const result = await fetchNdrPage(page, perPage);
    allRecords.push(...result.records);
    total = result.total;

    if (result.nextPage === null) break;
    page = result.nextPage;
  }

  return allRecords;
}


import { NextResponse } from "next/server";
import { getNdrEvents } from "@/lib/tms";

export async function GET() {
  try {
    const result = await getNdrEvents(1);

    return NextResponse.json({
      success: true,
      total: result.total,
      page: result.page,
      recordsReceived: result.data?.length ?? 0,
    });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error
          ? error.message
          : "TMS connection failed",
      },
      { status: 500 }
    );
  }
}

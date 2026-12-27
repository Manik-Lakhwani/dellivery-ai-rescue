import { NextResponse } from "next/server";
import { GeminiError, getGeminiModel, sendGeminiPrompt } from "@/lib/gemini";

export async function GET() {
  const model = getGeminiModel();

  try {
    const response = await sendGeminiPrompt("Reply with exactly: OK", 15_000);

    if (!response.trim()) {
      throw new GeminiError("Gemini returned an empty response", 502);
    }

    return NextResponse.json({
      success: true,
      model,
      message: "Gemini connection successful",
    });
  } catch (error) {
    const geminiError = error instanceof GeminiError
      ? error
      : new GeminiError("Gemini request failed", 502);

    const status = geminiError.statusCode ?? 502;

    return NextResponse.json(
      {
        success: false,
        model,
        error: geminiError.message,
      },
      { status }
    );
  }
}

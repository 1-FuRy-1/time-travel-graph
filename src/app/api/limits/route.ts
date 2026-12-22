import { NextResponse } from "next/server";
import { UPLOAD_LIMITS } from "@/config/limits";

export async function GET() {
  return NextResponse.json({ limits: UPLOAD_LIMITS }, { status: 200 });
}

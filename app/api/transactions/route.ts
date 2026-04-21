import { NextRequest, NextResponse } from "next/server";
import { TransactionLogger } from "@/lib/transactionLogger";

export async function GET(req: NextRequest) {
  const address = req.nextUrl.searchParams.get("address");
  const days = parseInt(req.nextUrl.searchParams.get("days") || "30");

  if (!address) {
    return NextResponse.json({ error: "Address required" }, { status: 400 });
  }

  const logger = new TransactionLogger(address);
  const summary = logger.getSummary(days);
  const transactions = logger.getRange(Date.now() - days * 86400000);

  return NextResponse.json({ transactions, summary });
}

export async function POST(req: NextRequest) {
  const { address, amount, category, label } = await req.json();

  if (!address || !amount || !category || !label) {
    return NextResponse.json({ error: "Missing fields" }, { status: 400 });
  }

  const logger = new TransactionLogger(address);
  const txn = logger.logManual(parseFloat(amount), category, label);

  return NextResponse.json({ transaction: txn });
}
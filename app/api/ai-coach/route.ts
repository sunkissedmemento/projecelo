import { NextRequest, NextResponse } from "next/server";

export interface FinancialData {
  income: number;
  frequency: "weekly" | "monthly";
  allocation: { needs: number; wants: number; savings: number };
  dailyLimit: number;
  mode: "strict" | "flexible";
  moneyState: {
    totalBalance: number;
    spendableToday: number;
    lockedSavings: number;
    reservedForBills: number;
  };
  transactions: Array<{
    amount: number;
    category: "needs" | "wants" | "savings";
    label: string;
    timestamp: number;
    source: "onchain" | "manual";
  }>;
  savingsGoals: Array<{
    label: string;
    target: number;
    saved: number;
    deadline: string;
  }>;
  upcomingBills: Array<{
    name: string;
    amount: number;
    dueDay: number;
  }>;
}

function buildPrompt(data: FinancialData): string {
  const now = Date.now();
  const dayMs = 86400000;
  const weekMs = 7 * dayMs;
  const monthMs = 30 * dayMs;

  const spendByCategory = { needs: 0, wants: 0, savings: 0 };
  const spendThisWeek = { needs: 0, wants: 0, savings: 0 };
  let totalSpentMonth = 0;

  for (const t of data.transactions) {
    const age = now - t.timestamp;
    if (age <= monthMs) {
      spendByCategory[t.category] += t.amount;
      totalSpentMonth += t.amount;
    }
    if (age <= weekMs) {
      spendThisWeek[t.category] += t.amount;
    }
  }

  const monthly = data.frequency === "monthly" ? data.income : data.income * 4;
  const budgets = {
    needs: (monthly * data.allocation.needs) / 100,
    wants: (monthly * data.allocation.wants) / 100,
    savings: (monthly * data.allocation.savings) / 100,
  };

  const goalsInfo = data.savingsGoals.map((g) => {
    const daysLeft = Math.max(
      0,
      Math.round((new Date(g.deadline).getTime() - now) / dayMs)
    );
    const remaining = g.target - g.saved;
    const dailyNeeded = daysLeft > 0 ? remaining / daysLeft : 0;
    const pct = ((g.saved / g.target) * 100).toFixed(1);
    return `${g.label}: ₱${g.saved.toLocaleString()} / ₱${g.target.toLocaleString()} (${pct}%), ${daysLeft} days left, need ₱${Math.round(dailyNeeded)}/day`;
  });

  const today = new Date().getDate();
  const billsInfo = data.upcomingBills.map((b) => {
    const daysUntil =
      b.dueDay >= today ? b.dueDay - today : 30 - today + b.dueDay;
    return `${b.name}: ₱${b.amount.toLocaleString()} due in ${daysUntil} days`;
  });

  return `You are a financial coach for a MiniPay (Celo blockchain) budget app user in the Philippines.

USER PROFILE:
- Monthly income: ₱${monthly.toLocaleString()}
- Budget allocation: ${data.allocation.needs}% needs / ${data.allocation.wants}% wants / ${data.allocation.savings}% savings
- Daily limit: ₱${data.dailyLimit}
- Mode: ${data.mode}

THIS MONTH'S SPENDING:
- Needs: ₱${spendByCategory.needs.toLocaleString()} / ₱${Math.round(budgets.needs).toLocaleString()}
- Wants: ₱${spendByCategory.wants.toLocaleString()} / ₱${Math.round(budgets.wants).toLocaleString()}
- Total spent: ₱${totalSpentMonth.toLocaleString()}

CURRENT BALANCES:
- Total: ₱${data.moneyState.totalBalance.toLocaleString()}
- Spendable today: ₱${data.moneyState.spendableToday.toLocaleString()}

SAVINGS GOALS:
${goalsInfo.join("\n")}

UPCOMING BILLS:
${billsInfo.join("\n")}

Respond EXACTLY in this format:

STATUS: ...

WARNINGS:
• ...
• ...

SUGGESTIONS:
• ...
• ...
• ...`;
}

export async function POST(req: NextRequest) {
  try {
    const data: FinancialData = await req.json();
    const prompt = buildPrompt(data);

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            maxOutputTokens: 400,
            temperature: 0.7,
          },
        }),
      }
    );

    const result = await res.json();

    const text =
      result?.candidates?.[0]?.content?.parts?.[0]?.text || "";

    return NextResponse.json({ insight: text });
  } catch (error) {
    console.error("Gemini error:", error);
    return NextResponse.json(
      { error: "Failed to generate insights" },
      { status: 500 }
    );
  }
}
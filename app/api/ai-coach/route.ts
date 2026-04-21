import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
 
const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY!,
});
 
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
 
  // Compute spend summaries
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
 
  // Monthly budget
  const monthly = data.frequency === "monthly" ? data.income : data.income * 4;
  const budgets = {
    needs: (monthly * data.allocation.needs) / 100,
    wants: (monthly * data.allocation.wants) / 100,
    savings: (monthly * data.allocation.savings) / 100,
  };
 
  // Savings progress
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
 
  // Upcoming bills
  const today = new Date().getDate();
  const billsInfo = data.upcomingBills.map((b) => {
    const daysUntil = b.dueDay >= today ? b.dueDay - today : 30 - today + b.dueDay;
    return `${b.name}: ₱${b.amount.toLocaleString()} due in ${daysUntil} days`;
  });
 
  return `You are a financial coach for a MiniPay (Celo blockchain) budget app user in the Philippines.
 
USER PROFILE:
- Monthly income: ₱${monthly.toLocaleString()}
- Budget allocation: ${data.allocation.needs}% needs / ${data.allocation.wants}% wants / ${data.allocation.savings}% savings
- Daily limit: ₱${data.dailyLimit}
- Mode: ${data.mode}
 
THIS MONTH'S SPENDING (30 days):
- Needs: ₱${spendByCategory.needs.toLocaleString()} / budget ₱${Math.round(budgets.needs).toLocaleString()} (${((spendByCategory.needs / budgets.needs) * 100).toFixed(0)}%)
- Wants: ₱${spendByCategory.wants.toLocaleString()} / budget ₱${Math.round(budgets.wants).toLocaleString()} (${((spendByCategory.wants / budgets.wants) * 100).toFixed(0)}%)
- Savings: ₱${spendByCategory.savings.toLocaleString()} / budget ₱${Math.round(budgets.savings).toLocaleString()}
- Total spent: ₱${totalSpentMonth.toLocaleString()}
 
THIS WEEK:
- Needs: ₱${spendThisWeek.needs.toLocaleString()}
- Wants: ₱${spendThisWeek.wants.toLocaleString()}
 
CURRENT BALANCES:
- Total: ₱${data.moneyState.totalBalance.toLocaleString()}
- Spendable today: ₱${data.moneyState.spendableToday.toLocaleString()}
- Locked savings: ₱${data.moneyState.lockedSavings.toLocaleString()}
- Reserved for bills: ₱${data.moneyState.reservedForBills.toLocaleString()}
 
SAVINGS GOALS:
${goalsInfo.join("\n")}
 
UPCOMING BILLS:
${billsInfo.join("\n")}
 
Analyze this data and respond with exactly this structure:
 
STATUS: [one sentence on overall financial health]
 
WARNINGS:
• [warning 1 with specific numbers, or "None" if all good]
• [warning 2 if applicable]
 
SUGGESTIONS:
• [specific actionable tip with ₱ amounts]
• [specific actionable tip]
• [optional third tip]
 
Keep total response under 180 words. Be direct and specific. Use ₱ for all amounts.`;
}
 
export async function POST(req: NextRequest) {
  try {
    const data: FinancialData = await req.json();
 
    const message = await anthropic.messages.create({
      model: "claude-sonnet-4-20250514",
      max_tokens: 512,
      messages: [
        {
          role: "user",
          content: buildPrompt(data),
        },
      ],
    });
 
    const text =
      message.content[0].type === "text" ? message.content[0].text : "";
 
    return NextResponse.json({ insight: text });
  } catch (error) {
    console.error("AI coach error:", error);
    return NextResponse.json(
      { error: "Failed to generate insights" },
      { status: 500 }
    );
  }
}
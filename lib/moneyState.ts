import { readContract } from "viem/actions";
 
export interface MoneyState {
  totalBalance: number;
  spendableToday: number;
  lockedSavings: number;
  reservedForBills: number;
  spentToday: number;
  dailyLimit: number;
}
 
const MONEY_STATE_ABI = [
  {
    name: "getMoneyState",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "user", type: "address" }],
    outputs: [
      { name: "totalBalance", type: "uint256" },
      { name: "spendableToday", type: "uint256" },
      { name: "lockedSavings", type: "uint256" },
      { name: "reservedForBills", type: "uint256" },
      { name: "spentToday", type: "uint256" },
      { name: "dailyLimit", type: "uint256" },
    ],
  },
] as const;
 
export async function getMoneyState(
  userAddress: string
): Promise<MoneyState> {
  const result = await publicClient.readContract({
    address: VAULT_ADDRESS,
    abi: MONEY_STATE_ABI,
    functionName: "getMoneyState",
    args: [userAddress as `0x${string}`],
  });
 
  return {
    totalBalance: Number(result[0]) / 1e18,
    spendableToday: Number(result[1]) / 1e18,
    lockedSavings: Number(result[2]) / 1e18,
    reservedForBills: Number(result[3]) / 1e18,
    spentToday: Number(result[4]) / 1e18,
    dailyLimit: Number(result[5]) / 1e18,
  };
}
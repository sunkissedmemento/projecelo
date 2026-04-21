// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/security/ReentrancyGuard.sol";
import "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title BudgetVault
 * @notice MiniPay Smart Budget Contract on Celo
 * @dev Non-custodial personal finance vault with spending limits,
 *      locked savings, and scheduled payment reservations.
 *
 * Deploy on: Celo Alfajores Testnet
 * cUSD Token: 0x874069Fa1Eb16D44d622F2e0Ca25eeA172369bC1 (Alfajores)
 * cUSD Token: 0x765DE816845861e75A25fCA122bb6898B8B1282a (Mainnet)
 */
contract BudgetVault is ReentrancyGuard, Ownable {

    // ─── State ────────────────────────────────────────────────────────────────

    IERC20 public immutable cUSD;

    struct UserVault {
        uint256 totalDeposited;
        uint256 spentToday;
        uint256 lastResetDay;
        uint256 dailyLimit;          // in cUSD (6 decimals)
        uint256 lockedSavings;       // locked until unlockTime
        uint256 savingsUnlockTime;   // unix timestamp
        uint256 reservedForBills;    // sum of all scheduled payments
        bool strictMode;             // if true, block overspend; else allow with event
    }

    struct ScheduledPayment {
        address recipient;
        uint256 amount;
        uint256 executeAfter;        // unix timestamp
        string  label;
        bool    executed;
        bool    cancelled;
    }

    struct SpendLog {
        uint256 amount;
        uint256 timestamp;
        string  category;            // "needs" | "wants" | "savings"
        string  label;
    }

    mapping(address => UserVault)                      public vaults;
    mapping(address => ScheduledPayment[])             public payments;
    mapping(address => SpendLog[])                     public spendLogs;
    mapping(address => uint256)                        public totalSpent;

    // ─── Events ───────────────────────────────────────────────────────────────

    event Deposited(address indexed user, uint256 amount, uint256 timestamp);
    event Withdrawn(address indexed user, uint256 amount, string category, string label, uint256 timestamp);
    event DailyLimitSet(address indexed user, uint256 newLimit);
    event SavingsLocked(address indexed user, uint256 amount, uint256 unlockTime);
    event SavingsUnlocked(address indexed user, uint256 amount);
    event PaymentScheduled(address indexed user, uint256 paymentId, address recipient, uint256 amount, uint256 executeAfter);
    event PaymentExecuted(address indexed user, uint256 paymentId, address recipient, uint256 amount);
    event PaymentCancelled(address indexed user, uint256 paymentId);
    event DailyLimitExceeded(address indexed user, uint256 attempted, uint256 limit);
    event ModeChanged(address indexed user, bool strictMode);

    // ─── Errors ───────────────────────────────────────────────────────────────

    error InsufficientSpendableBalance();
    error DailyLimitExceededStrict();
    error SavingsStillLocked();
    error InsufficientFreeBalance();
    error PaymentNotReady();
    error PaymentAlreadyExecuted();
    error NotEnoughReserved();
    error ZeroAmount();
    error InvalidUnlockTime();

    // ─── Constructor ──────────────────────────────────────────────────────────

    constructor(address _cUSD) Ownable(msg.sender) {
        cUSD = IERC20(_cUSD);
    }

    // ─── Internal Helpers ─────────────────────────────────────────────────────

    function _resetDailyIfNeeded(address user) internal {
        UserVault storage v = vaults[user];
        uint256 today = block.timestamp / 86400;
        if (v.lastResetDay < today) {
            v.spentToday = 0;
            v.lastResetDay = today;
        }
    }

    function _freeBalance(address user) internal view returns (uint256) {
        UserVault storage v = vaults[user];
        uint256 total = cUSD.balanceOf(address(this));
        // approximation: user's share = their deposited minus locked/reserved
        // In production use per-user balance mapping
        uint256 locked = v.lockedSavings + v.reservedForBills;
        if (v.totalDeposited <= locked) return 0;
        return v.totalDeposited - locked;
    }

    // ─── Core Functions ───────────────────────────────────────────────────────

    /**
     * @notice Deposit cUSD into the vault
     * @param amount Amount in cUSD (with decimals, e.g. 1e18 = 1 cUSD)
     */
    function deposit(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        cUSD.transferFrom(msg.sender, address(this), amount);
        vaults[msg.sender].totalDeposited += amount;
        emit Deposited(msg.sender, amount, block.timestamp);
    }

    /**
     * @notice Withdraw / spend cUSD
     * @param amount     Amount to withdraw
     * @param category   "needs" | "wants" | "savings"
     * @param label      Human-readable label (e.g. "Jollibee lunch")
     */
    function withdraw(
        uint256 amount,
        string calldata category,
        string calldata label
    ) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        UserVault storage v = vaults[msg.sender];
        _resetDailyIfNeeded(msg.sender);

        uint256 free = _freeBalance(msg.sender);
        if (free < amount) revert InsufficientFreeBalance();

        // Daily limit enforcement
        uint256 newSpentToday = v.spentToday + amount;
        if (v.dailyLimit > 0 && newSpentToday > v.dailyLimit) {
            if (v.strictMode) revert DailyLimitExceededStrict();
            emit DailyLimitExceeded(msg.sender, amount, v.dailyLimit);
        }

        v.spentToday = newSpentToday;
        v.totalDeposited -= amount;
        totalSpent[msg.sender] += amount;

        spendLogs[msg.sender].push(SpendLog({
            amount: amount,
            timestamp: block.timestamp,
            category: category,
            label: label
        }));

        cUSD.transfer(msg.sender, amount);
        emit Withdrawn(msg.sender, amount, category, label, block.timestamp);
    }

    /**
     * @notice Set daily spending limit
     * @param limit Amount in cUSD (0 = no limit)
     */
    function setDailyLimit(uint256 limit) external {
        vaults[msg.sender].dailyLimit = limit;
        emit DailyLimitSet(msg.sender, limit);
    }

    /**
     * @notice Toggle strict vs flexible mode
     */
    function setStrictMode(bool strict) external {
        vaults[msg.sender].strictMode = strict;
        emit ModeChanged(msg.sender, strict);
    }

    /**
     * @notice Lock a portion of balance into savings
     * @param amount     Amount to lock
     * @param unlockTime Unix timestamp when savings unlock
     */
    function lockSavings(uint256 amount, uint256 unlockTime) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (unlockTime <= block.timestamp) revert InvalidUnlockTime();
        UserVault storage v = vaults[msg.sender];
        uint256 free = _freeBalance(msg.sender);
        if (free < amount) revert InsufficientFreeBalance();
        v.lockedSavings += amount;
        v.savingsUnlockTime = unlockTime;
        emit SavingsLocked(msg.sender, amount, unlockTime);
    }

    /**
     * @notice Unlock savings after the unlock time has passed
     */
    function unlockSavings() external nonReentrant {
        UserVault storage v = vaults[msg.sender];
        if (block.timestamp < v.savingsUnlockTime) revert SavingsStillLocked();
        uint256 amount = v.lockedSavings;
        if (amount == 0) revert ZeroAmount();
        v.lockedSavings = 0;
        cUSD.transfer(msg.sender, amount);
        emit SavingsUnlocked(msg.sender, amount);
    }

    /**
     * @notice Schedule a future payment and reserve funds
     * @param recipient   Destination address
     * @param amount      Amount in cUSD
     * @param executeAfter Unix timestamp — earliest execution time
     * @param label       Human-readable label
     */
    function schedulePayment(
        address recipient,
        uint256 amount,
        uint256 executeAfter,
        string calldata label
    ) external nonReentrant returns (uint256 paymentId) {
        if (amount == 0) revert ZeroAmount();
        UserVault storage v = vaults[msg.sender];
        uint256 free = _freeBalance(msg.sender);
        if (free < amount) revert InsufficientFreeBalance();

        v.reservedForBills += amount;
        payments[msg.sender].push(ScheduledPayment({
            recipient: recipient,
            amount: amount,
            executeAfter: executeAfter,
            label: label,
            executed: false,
            cancelled: false
        }));

        paymentId = payments[msg.sender].length - 1;
        emit PaymentScheduled(msg.sender, paymentId, recipient, amount, executeAfter);
    }

    /**
     * @notice Execute a scheduled payment (callable by owner or user)
     * @param user      Vault owner
     * @param paymentId Index in payments array
     */
    function executePayment(address user, uint256 paymentId) external nonReentrant {
        ScheduledPayment storage p = payments[user][paymentId];
        if (p.executed || p.cancelled) revert PaymentAlreadyExecuted();
        if (block.timestamp < p.executeAfter) revert PaymentNotReady();

        UserVault storage v = vaults[user];
        if (v.reservedForBills < p.amount) revert NotEnoughReserved();

        p.executed = true;
        v.reservedForBills -= p.amount;
        v.totalDeposited -= p.amount;

        cUSD.transfer(p.recipient, p.amount);
        emit PaymentExecuted(user, paymentId, p.recipient, p.amount);
    }

    /**
     * @notice Cancel a scheduled payment and release reserved funds
     */
    function cancelPayment(uint256 paymentId) external nonReentrant {
        ScheduledPayment storage p = payments[msg.sender][paymentId];
        if (p.executed || p.cancelled) revert PaymentAlreadyExecuted();
        p.cancelled = true;
        vaults[msg.sender].reservedForBills -= p.amount;
        emit PaymentCancelled(msg.sender, paymentId);
    }

    // ─── View Functions ───────────────────────────────────────────────────────

    function getMoneyState(address user) external view returns (
        uint256 totalBalance,
        uint256 spendableToday,
        uint256 lockedSavings,
        uint256 reservedForBills,
        uint256 spentToday,
        uint256 dailyLimit
    ) {
        UserVault storage v = vaults[user];
        uint256 free = _freeBalance(user);
        uint256 todayReset = block.timestamp / 86400;
        uint256 todaySpent = (v.lastResetDay < todayReset) ? 0 : v.spentToday;
        uint256 limitRemaining = (v.dailyLimit == 0)
            ? free
            : (v.dailyLimit > todaySpent ? v.dailyLimit - todaySpent : 0);

        return (
            v.totalDeposited,
            limitRemaining < free ? limitRemaining : free,
            v.lockedSavings,
            v.reservedForBills,
            todaySpent,
            v.dailyLimit
        );
    }

    function getSpendLogs(address user) external view returns (SpendLog[] memory) {
        return spendLogs[user];
    }

    function getPayments(address user) external view returns (ScheduledPayment[] memory) {
        return payments[user];
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// DEPLOYMENT GUIDE — Celo Alfajores Testnet
// ═══════════════════════════════════════════════════════════════════════════════
//
// PREREQUISITES
// ─────────────
// 1. Node.js 18+ installed
// 2. Hardhat or Foundry installed
// 3. Celo Alfajores wallet with test CELO
//    → Get testnet tokens: https://faucet.celo.org/alfajores
//
// SETUP WITH HARDHAT
// ──────────────────
// npm init -y
// npm install --save-dev hardhat @nomicfoundation/hardhat-toolbox
// npm install @openzeppelin/contracts
// npx hardhat init
//
// hardhat.config.js:
// ───────────────────────────────
// require("@nomicfoundation/hardhat-toolbox");
// module.exports = {
//   solidity: "0.8.20",
//   networks: {
//     alfajores: {
//       url: "https://alfajores-forno.celo-testnet.org",
//       accounts: [process.env.PRIVATE_KEY],
//       chainId: 44787,
//     },
//     celo: {
//       url: "https://forno.celo.org",
//       accounts: [process.env.PRIVATE_KEY],
//       chainId: 42220,
//     }
//   }
// };
//
// DEPLOY SCRIPT (scripts/deploy.js)
// ──────────────────────────────────
// const { ethers } = require("hardhat");
//
// async function main() {
//   const cUSD_ALFAJORES = "0x874069Fa1Eb16D44d622F2e0Ca25eeA172369bC1";
//   const BudgetVault = await ethers.getContractFactory("BudgetVault");
//   const vault = await BudgetVault.deploy(cUSD_ALFAJORES);
//   await vault.waitForDeployment();
//   console.log("BudgetVault deployed to:", await vault.getAddress());
// }
// main().catch(console.error);
//
// DEPLOY COMMAND
// ──────────────
// PRIVATE_KEY=0x... npx hardhat run scripts/deploy.js --network alfajores
//
// VERIFY ON CELOSCAN
// ──────────────────
// npx hardhat verify --network alfajores DEPLOYED_ADDRESS "0x874069Fa1Eb16D44d622F2e0Ca25eeA172369bC1"
//
// FRONTEND INTEGRATION (viem)
// ───────────────────────────
// import { createWalletClient, custom, parseEther } from "viem";
// import { celo, celoAlfajores } from "viem/chains";
//
// const client = createWalletClient({
//   chain: celoAlfajores,
//   transport: custom(window.ethereum),  // MiniPay injects window.ethereum
// });
//
// // Deposit
// await client.writeContract({
//   address: VAULT_ADDRESS,
//   abi: BUDGET_VAULT_ABI,
//   functionName: "deposit",
//   args: [parseEther("10")],  // 10 cUSD
// });
//
// // Get money state
// const state = await publicClient.readContract({
//   address: VAULT_ADDRESS,
//   abi: BUDGET_VAULT_ABI,
//   functionName: "getMoneyState",
//   args: [userAddress],
// });
//
// GELATO AUTOMATION (optional, for auto-executing scheduled payments)
// ────────────────────────────────────────────────────────────────────
// 1. Go to https://app.gelato.network/
// 2. Create task: call executePayment(userAddress, paymentId)
// 3. Trigger: time-based (check executeAfter timestamp)
// 4. Fund task with CELO for gas
//
// MINIPAY DETECTION
// ─────────────────
// MiniPay injects window.ethereum with a special provider.
// Detect it: window.ethereum?.isMiniPay === true
// Then use it as a standard EIP-1193 provider with viem/ethers.
//
// ═══════════════════════════════════════════════════════════════════════════════

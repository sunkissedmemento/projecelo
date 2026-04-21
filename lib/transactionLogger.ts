export class TransactionLogger {
  address: string;

  constructor(address: string) {
    this.address = address;
  }

  getSummary(days: number) {
    // TODO: implement
    return {
      total: 0,
      count: 0,
    };
  }

  getRange(from: number) {
    // TODO: implement
    return [];
  }

  logManual(amount: number, category: string, label: string) {
    return {
      id: Date.now(),
      amount,
      category,
      label,
      address: this.address,
    };
  }
}
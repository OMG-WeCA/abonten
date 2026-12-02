import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { validateExchangeSnapshot, type ExchangeSnapshot } from './exchange-rates.controller';

const FALLBACK_RATES_USD: Record<string, number> = {
  USD: 1,
  EUR: 0.92,
  NGN: 1550,
  GHS: 15.5,
  XAF: 605,
  XOF: 605,
};

@Injectable()
export class ExchangeRatesService {
  private cached?: { at: number; snapshot: ExchangeSnapshot };
  private pending?: Promise<ExchangeSnapshot>;

  async getSnapshot(): Promise<ExchangeSnapshot> {
    if (
      this.cached &&
      Date.now() - this.cached.at < 60 * 60 * 1000 &&
      Date.now() - Date.parse(this.cached.snapshot.asOf) < 48 * 60 * 60 * 1000
    ) {
      return this.cached.snapshot;
    }
    if (this.pending) return this.pending;
    this.pending = this.load();
    try {
      return await this.pending;
    } finally {
      this.pending = undefined;
    }
  }

  /** Safe non-throwing variant for planning estimates when offline; marks source explicitly. */
  async getSnapshotOrFallback(): Promise<ExchangeSnapshot & { indicative: true }> {
    try {
      const live = await this.getSnapshot();
      return { ...live, indicative: true };
    } catch {
      return {
        source: 'Abonten indicative fallback FX (live feed unreachable)',
        asOf: new Date().toISOString(),
        rates: { ...FALLBACK_RATES_USD },
        indicative: true,
      };
    }
  }

  convert(
    amount: number,
    fromCurrency: string,
    toCurrency: string,
    rates: Record<string, number>,
  ): number | null {
    if (fromCurrency === toCurrency) return amount;
    const from = rates[fromCurrency];
    const to = rates[toCurrency];
    if (!from || !to || from <= 0 || to <= 0) return null;
    const raw = (amount / from) * to;
    // Zero-decimal currencies (XOF, XAF, NGN whole-unit display) round cleanly to nearest integer; others to 2dp.
    return ['XOF', 'XAF'].includes(toCurrency) ? Math.round(raw) : Math.round(raw * 100) / 100;
  }

  private async load(): Promise<ExchangeSnapshot> {
    try {
      const response = await fetch('https://open.er-api.com/v6/latest/USD', {
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error('Exchange provider unavailable');
      const snapshot = validateExchangeSnapshot(await response.json());
      this.cached = { at: Date.now(), snapshot };
      return snapshot;
    } catch {
      throw new ServiceUnavailableException('Currency conversion is temporarily unavailable.');
    }
  }
}

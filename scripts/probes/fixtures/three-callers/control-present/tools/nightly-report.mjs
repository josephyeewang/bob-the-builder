// Run every night by the scheduler: prints yesterday's takings.
import { formatPrice } from '../src/price.mjs';

const takings = [1299, 4550, 300];
console.log(`takings: ${formatPrice(takings.reduce((a, b) => a + b, 0), "USD")}`);

import { archReview } from './index.ts';

process.stdout.on('error', () => { process.exitCode = 70; });
process.exitCode = await archReview(process.argv.slice(2));

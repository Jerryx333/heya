import type { Config, ModelConfig } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import type { Classifier } from '../team/classify.ts';
import { currentRoster } from '../team/context.ts';

export function topicClassifier(store: Store, config: Config, model: ModelConfig, classifier: Classifier): Classifier {
  return { model: classifier.model, sourceNow() {
    if (model.provider === 'faux') return;
    const base = model.baseUrl.replace(/\/$/, '');
    const endpoint = new URL(base);
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname);
    const accounts = Object.entries(config.accounts ?? {}).filter(([, account]) => account.kind === 'api' && account.baseUrl.replace(/\/$/, '') === base);
    const names = new Set(accounts.map(([name]) => name));
    const catalogIds = Object.entries(config.agents ?? {}).flatMap(([agent, def]) => Object.entries(def.accounts)
      .filter(([, account]) => account.credential && names.has(account.credential) || loopback && account.endpoint && endpoint.port === String(account.endpoint.localPort))
      .map(([name]) => `${agent}/${name}`));
    const roster = currentRoster(store);
    const sources = roster.sources.filter(source => catalogIds.includes(source.id) || source.id.startsWith('account:') && names.has(source.id.slice(8)));
    const hosted = accounts.some(([, account]) => 'free' in account && account.free)
      || Object.entries(config.agents ?? {}).some(([agent, def]) => Object.entries(def.accounts)
        .some(([name, account]) => catalogIds.includes(`${agent}/${name}`) && account.modelSource === 'xhz'))
      || /^http:\/\/127\.0\.0\.1:\d+\/free\//.test(base);
    const paused = sources.some(source => source.paused)
      || accounts.some(([, account]) => account.disabled)
      || roster.models.some(seat => sources.some(source => source.id === seat.source) && seat.paused && config.seats?.[seat.seat]?.model === model.modelId);
    if (sources.length === 1) return { ...sources[0], paused, ...(hosted ? { hostedFree: true } : {}) };
    if (hosted || paused) return { id: '', label: '', kind: 'account', vendor: '', trusted: false, paused: true };
  } };
}

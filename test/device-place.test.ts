import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/config/index.ts';
import { placeLabel, validPlaces } from '../src/store/device-place.ts';

const places = [{ name: '公司', cidr: '10.1.0.0/16' }, { name: '会议室', cidr: '10.1.9.0/24' }];

test('device place: subnets name the place, the longest prefix winning; anything else is outside', () => {
  assert.equal(placeLabel('wifi 10.1.1.57/24', places), '在公司');
  assert.equal(placeLabel('wifi 10.1.9.3/24', places), '在会议室');
  assert.equal(placeLabel('wifi 10.2.0.1/24', places), '连着别的 Wi-Fi，多半在外面');
  assert.equal(placeLabel('wifi 10.2.0.1/24'), '连着 Wi-Fi');
  assert.equal(placeLabel('cellular', places), '用流量，多半在外面');
  assert.equal(placeLabel('wifi', places), '连着 Wi-Fi，认不出是哪');
  assert.equal(placeLabel('other', places), '连着有线或别的网络');
  for (const bad of [undefined, ['cellular'], '', 'wifi ', 'wifi 10.1.1.256/24', 'wifi 10.1.1.1', 'wifi 10.1.1.1/24 x', 'wifi 10.1.1.57/33', 'wifi 10.1.1.57/99', 'Cellular'])
    assert.equal(placeLabel(bad as string | undefined, places), undefined, String(bad));
});

test('device place: app.places takes up to 16 named IPv4 subnets and nothing else', () => {
  assert.equal(validPlaces(places), true);
  for (const bad of [{}, [{ name: '家' }], [{ name: '', cidr: '10.0.0.0/8' }], [{ name: '家', cidr: '10.0.0.0/33' }], [{ name: '家', cidr: '10.0.0.0/4' }],
    [{ name: '家', cidr: '10.0.0/24' }], [{ name: '[老板', cidr: '10.0.0.0/8' }], [{ name: '家\u2028x', cidr: '10.0.0.0/8' }], [{ name: '家\u202ex', cidr: '10.0.0.0/8' }], [{ name: '家', cidr: '10.0.0.0/8', extra: 1 }], Array(17).fill({ name: '家', cidr: '10.0.0.0/8' })])
    assert.equal(validPlaces(bad), false, JSON.stringify(bad).slice(0, 60));
  const config = (app: unknown) => parseConfig({ model: { provider: 'faux', responses: [] }, agent: { kind: 'claude', runtime: 'hc' }, app });
  assert.deepEqual(config({ port: 8790, places }).app?.places, places);
  assert.throws(() => config({ port: 8790, places: [{ name: '家', cidr: 'x' }] }), /app\.places/);
});

test('device place: a reached probe names its place whatever the subnet; an unreached one makes it only likely', () => {
  const probed = [{ name: '家', cidr: '192.168.1.0/24', probe: 'home-mac.local:22' }, { name: '公司', cidr: '10.1.1.0/24' }];
  assert.equal(placeLabel('wifi 192.168.1.20/24 near home-mac.local:22', probed), '在家');
  assert.equal(placeLabel('wifi 172.16.0.9/24 near home-mac.local:22', probed), '在家');
  assert.equal(placeLabel('wifi 192.168.1.20/24', probed), '可能在家，网段对得上但没连到那里的电脑');
  assert.equal(placeLabel('wifi 10.1.1.5/24', probed), '在公司');
  assert.equal(placeLabel('wifi 192.168.1.20/24 near other.local:22', probed), undefined, 'a probe heya never handed out');
  assert.equal(validPlaces(probed), true);
  for (const probe of ['home-mac.local', 'a b:22', 'x:99999', '-x:22'])
    assert.equal(validPlaces([{ name: '家', cidr: '192.168.1.0/24', probe }]), false, probe);
  assert.equal(validPlaces([...probed, { name: '别处', cidr: '10.0.0.0/8', probe: 'home-mac.local:22' }]), false, 'probes are distinct');
});

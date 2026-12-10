import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_WIZARD_SELECTION, hasWizardQuery, mergeWizardQuery, parseWizardQuery, wizardQueryParams, type WizardQueryRules, type WizardSelection,
} from './wizard-url-state';

const RULES: WizardQueryRules = {
  isService: (id) => id === 'cut' || id === 'consult',
  isOriginFor: (origin, service) => origin === 'balayage' && service === 'consult',
  isStylist: (id) => id === 'lox' || id === 'any',
  isDate: (date) => date >= '2026-12-10' && date <= '2026-12-23',
};
const full = { service: 'cut', stylist: 'lox', date: '2026-12-14', time: '10:30', step: 'confirm' };
const parse = (query: Record<string, string | string[] | undefined>) => parseWizardQuery(query, RULES);

test('a complete query restores every choice at the confirm step', () => {
  assert.deepEqual(parse(full), { serviceId: 'cut', originId: null, stylistId: 'lox', date: '2026-12-14', time: '10:30', step: 'CONFIRM' });
  assert.deepEqual(parseWizardQuery(new URLSearchParams(full), RULES), parse(full), 'URLSearchParams reads the same');
  assert.equal(parse({ ...full, step: undefined }).step, 'CONFIRM', 'no step: the furthest the choices reach');
  assert.equal(parse({ ...full, step: 'date' }).step, 'DATE', 'an earlier step asked for is honoured');
  assert.equal(parse({ ...full, step: ['stylist', 'confirm'] }).step, 'STYLIST', 'a repeated key uses its first value');
});

test('an unknown service drops everything: the customer starts at the services', () => {
  for (const service of [undefined, '', 'retired-service', 'x'.repeat(65)]) {
    assert.deepEqual(parse({ ...full, service }), EMPTY_WIZARD_SELECTION, String(service));
  }
});

test('each stale value drops back exactly one step, keeping the choices before it', () => {
  assert.deepEqual(parse({ ...full, stylist: 'gone' }), { serviceId: 'cut', originId: null, stylistId: null, date: null, time: null, step: 'STYLIST' });
  assert.deepEqual(parse({ ...full, date: '2027-01-30' }), { serviceId: 'cut', originId: null, stylistId: 'lox', date: null, time: null, step: 'DATE' });
  assert.deepEqual(parse({ ...full, date: '14/12/2026' }).step, 'DATE');
  assert.deepEqual(parse({ ...full, time: '25:00' }), { serviceId: 'cut', originId: null, stylistId: 'lox', date: '2026-12-14', time: null, step: 'DATE' });
  assert.deepEqual(parse({ ...full, time: '10:30pm' }).time, null);
  assert.equal(parse({ ...full, step: 'teleport' }).step, 'CONFIRM', 'an unknown step is ignored');
  // A day or time without the choices before it means nothing.
  assert.deepEqual(parse({ service: 'cut', date: '2026-12-14', time: '10:30', step: 'confirm' }), { serviceId: 'cut', originId: null, stylistId: null, date: null, time: null, step: 'STYLIST' });
});

test('a consultation keeps the service it was booked for only when that really routes to it', () => {
  assert.equal(parse({ service: 'consult', for: 'balayage', step: 'stylist' }).originId, 'balayage');
  assert.equal(parse({ service: 'consult', for: 'cut', step: 'stylist' }).originId, null);
  assert.equal(parse({ service: 'cut', for: 'balayage', step: 'stylist' }).originId, null);
});

test('the query a selection writes reads back as the same selection', () => {
  const selections: WizardSelection[] = [
    { serviceId: 'cut', originId: null, stylistId: 'lox', date: '2026-12-14', time: '10:30', step: 'CONFIRM' },
    { serviceId: 'consult', originId: 'balayage', stylistId: 'any', date: '2026-12-11', time: null, step: 'DATE' },
    { serviceId: 'cut', originId: null, stylistId: null, date: null, time: null, step: 'STYLIST' },
  ];
  for (const selection of selections) {
    const query = new URLSearchParams(wizardQueryParams(selection));
    assert.deepEqual(parseWizardQuery(query, RULES), selection, query.toString());
  }
  assert.deepEqual(wizardQueryParams(EMPTY_WIZARD_SELECTION), [], 'nothing chosen: a bare /book');
  assert.deepEqual(wizardQueryParams({ ...EMPTY_WIZARD_SELECTION, serviceId: 'cut', date: '2026-12-14', step: 'STYLIST' }), [['service', 'cut'], ['step', 'stylist']],
    'the day the strip opens on is not written before a stylist is chosen');
});

test('merging keeps every other parameter and replaces only the wizard\'s own', () => {
  const selection: WizardSelection = { serviceId: 'cut', originId: null, stylistId: 'lox', date: '2026-12-14', time: '10:30', step: 'CONFIRM' };
  assert.equal(mergeWizardQuery('?utm_source=gbp&service=old&step=service', selection), '?utm_source=gbp&service=cut&stylist=lox&date=2026-12-14&time=10%3A30&step=confirm');
  assert.equal(mergeWizardQuery('', EMPTY_WIZARD_SELECTION), '');
  assert.equal(mergeWizardQuery('?utm_source=ig&service=cut', EMPTY_WIZARD_SELECTION), '?utm_source=ig');
});

test('only the wizard\'s keys count as a wizard query', () => {
  assert.equal(hasWizardQuery(new URLSearchParams('utm_source=gbp')), false);
  assert.equal(hasWizardQuery(new URLSearchParams('')), false);
  assert.equal(hasWizardQuery(new URLSearchParams('service=cut')), true);
  assert.equal(hasWizardQuery({ step: 'date' }), true);
});

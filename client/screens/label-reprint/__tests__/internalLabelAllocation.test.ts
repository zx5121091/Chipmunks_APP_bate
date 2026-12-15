import { calculateAllocation } from '../internalLabelAllocation';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));

it('allows a partial allocation and expands groups in physical package order', () => {
  const result = calculateAllocation([
    { id: 1, quantity: '3000', count: '10' },
    { id: 2, quantity: '500' },
    { id: 3, quantity: '4000', count: '2' },
  ], 40000);
  expect(result).toMatchObject({ ready: true, total: 38500, packCount: 13 });
  expect(result.groups.map(group => group.firstPack)).toEqual([1, 11, 12]);
  expect(result.quantities()).toEqual([...Array(10).fill(3000), 500, 4000, 4000]);
});

it('checks the group size separately from the combined ERP limit', () => {
  const groups = [{ id: 1, quantity: '10', count: '99' }, { id: 2, quantity: '10', count: '2' }];
  expect(calculateAllocation(groups, 1010).quantities()).toHaveLength(101);
  const excess = calculateAllocation(groups, 1009);
  expect(excess.error).toContain('超出 ERP 现存量 1 PCS');
  expect(excess.quantities()).toEqual([]);
});

it.each([
  { quantity: '', count: '2' },
  { quantity: '200', count: '' },
  { quantity: '200', count: '0' },
  { quantity: '200', count: '100' },
  { quantity: '200', count: '1.5' },
  { quantity: '200', count: '9007199254740991' },
  { quantity: '9007199254740991', count: '2' },
])('never expands an incomplete or unsafe batch %j into print tasks', row => {
  const allocation = calculateAllocation([{ id: 1, quantity: '10' }, { id: 2, ...row }], Number.MAX_SAFE_INTEGER);
  expect(allocation.ready).toBe(false);
  expect(allocation.quantities()).toEqual([]);
});

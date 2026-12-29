import { describe, expect, it } from 'vitest';
import { calc } from '../../src/lib/calc';

describe('calc', () => {
  it('follows operator precedence', () => {
    expect(calc('12*7+3')).toBe(87);
    expect(calc('2 + 3 * 4')).toBe(14);
    expect(calc('(2 + 3) * 4')).toBe(20);
    expect(calc('20 / 4 / 2')).toBe(2.5);
    expect(calc('17 % 5')).toBe(2);
  });

  it('supports unary signs and powers', () => {
    expect(calc('-5 + 2')).toBe(-3);
    expect(calc('2 ** 3 ** 2')).toBe(512);
    expect(calc('-(2 + 3)')).toBe(-5);
  });

  it('handles decimals', () => {
    expect(calc('.5 + 0.25')).toBe(0.75);
    expect(calc('1.5 * 2')).toBe(3);
  });

  it('is case for division by zero', () => {
    expect(() => calc('1 / 0')).toThrow("I can't divide by zero.");
    expect(() => calc('5 % 0')).toThrow("I can't divide by zero.");
  });

  it('rejects garbage and unbalanced input instead of using eval', () => {
    expect(() => calc('alert(1)')).toThrow();
    expect(() => calc('(1 + 2')).toThrow('Missing a closing ).');
    expect(() => calc('1 +')).toThrow();
    expect(() => calc('')).toThrow();
    expect(() => calc('1 2')).toThrow();
  });
});

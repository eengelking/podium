// The server's secret-pattern check is the one in plugin/core, not a copy (#1393).
import { describe, expect, it } from 'vitest';
import { secretPatternNames as core } from '../../../plugin/core/diffRedact.js';
import { secretPatternNames } from './secretPatterns.js';

describe('secretPatternNames on the server', () => {
  it('is the function the reporter uses', () => {
    expect(secretPatternNames).toBe(core);
  });

  it('names the pattern and not the value', () => {
    expect(secretPatternNames('DB_PASSWORD=' + 'hunter22')).toEqual(['value of a name that means a secret']);
  });
});

import { describe, expect, it } from 'vitest';
import { formatMongoText } from './formatMongoText';

describe('formatMongoText', () => {
  it('formats each statement and keeps the comments between them', () => {
    const text =
      '// paid\ndb.orders.find({status:"paid"}).limit(5)\n\n/* all */\ndb.orders.countDocuments({})';
    const formatted = formatMongoText(text);
    expect(formatted).toContain('// paid\ndb.orders.find({ status: "paid" }).limit(5);');
    expect(formatted).toContain('/* all */\ndb.orders.countDocuments(');
    expect(formatMongoText(formatted)).toBe(formatted);
  });

  it('leaves a statement with a comment inside as it is', () => {
    const text = 'db.orders.find({status:"paid" /* only these */})';
    expect(formatMongoText(text)).toBe(text);
  });

  it('leaves text with a mistake as it is', () => {
    expect(formatMongoText('db.orders.find({a:')).toBe('db.orders.find({a:');
  });
});

import { describe, it, expect } from 'vitest';
import { isCompoundDDL } from './MySQLAdapter';

describe('MySQLAdapter isCompoundDDL', () => {
  it('should identify basic CREATE TRIGGER with BEGIN/END as compound', () => {
    const sql = `
      CREATE TRIGGER trg_test BEFORE INSERT ON users FOR EACH ROW
      BEGIN
        SET NEW.created_at = NOW();
      END
    `;
    expect(isCompoundDDL(sql)).toBe(true);
  });

  it('should identify CREATE PROCEDURE with complex definer as compound', () => {
    const sql = `
      CREATE DEFINER = 'root user'@'localhost' PROCEDURE my_proc()
      BEGIN
        SELECT 1;
      END
    `;
    expect(isCompoundDDL(sql)).toBe(true);
  });

  it('should identify CREATE FUNCTION with comments and newlines as compound', () => {
    const sql = `
      /* Comment here */
      CREATE
      DEFINER = root@localhost
      FUNCTION my_func() RETURNS INT
      BEGIN
        -- nested comment
        RETURN 1;
      END
    `;
    expect(isCompoundDDL(sql)).toBe(true);
  });

  it('should identify CREATE EVENT as compound', () => {
    const sql = `
      CREATE EVENT my_event ON SCHEDULE EVERY 1 DAY
      DO BEGIN
        UPDATE sessions SET status = 'expired';
      END
    `;
    expect(isCompoundDDL(sql)).toBe(true);
  });

  it('should NOT identify CREATE TABLE as compound', () => {
    const sql = `CREATE TABLE users (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(255))`;
    expect(isCompoundDDL(sql)).toBe(false);
  });

  it('should NOT identify simple SELECT as compound', () => {
    const sql = `SELECT * FROM users WHERE id = 1;`;
    expect(isCompoundDDL(sql)).toBe(false);
  });

  it('should NOT identify trigger without BEGIN/END block as compound', () => {
    // Single-statement trigger body (doesn't need BEGIN...END or multipleStatements: true)
    const sql = `CREATE TRIGGER trg_test BEFORE INSERT ON users FOR EACH ROW SET NEW.val = 1`;
    expect(isCompoundDDL(sql)).toBe(false);
  });

  it('should NOT identify trigger without internal semicolons as compound', () => {
    // Even with BEGIN...END, if there are no internal semicolons, it is not compound
    const sql = `CREATE TRIGGER trg_test BEFORE INSERT ON users FOR EACH ROW BEGIN SET NEW.val = 1 END`;
    expect(isCompoundDDL(sql)).toBe(false);
  });

  it('should identify CREATE OR REPLACE PROCEDURE as compound', () => {
    const sql = `
      CREATE OR REPLACE PROCEDURE my_proc()
      BEGIN
        SELECT 1;
      END
    `;
    expect(isCompoundDDL(sql)).toBe(true);
  });

  it('should identify CREATE OR REPLACE FUNCTION with DEFINER as compound', () => {
    const sql = `
      CREATE OR REPLACE DEFINER = root@localhost FUNCTION my_func() RETURNS INT
      BEGIN
        RETURN 1;
      END
    `;
    expect(isCompoundDDL(sql)).toBe(true);
  });

  it('should identify CREATE OR REPLACE TRIGGER as compound', () => {
    const sql = `
      CREATE OR REPLACE TRIGGER trg_test BEFORE INSERT ON users FOR EACH ROW
      BEGIN
        SET NEW.created_at = NOW();
      END
    `;
    expect(isCompoundDDL(sql)).toBe(true);
  });
});

import Database from 'better-sqlite3';

declare function getLocalDb(): Database.Database;

export { getLocalDb };

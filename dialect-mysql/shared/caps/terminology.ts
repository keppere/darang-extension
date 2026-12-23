import {
  defaultTerminology,
  productWithVersion,
  type DialectTerminology
} from '@host/shared/dialects/terminology';

const mysqlLabel = productWithVersion('MySQL');

// MariaDB reports through the MySQL protocol, so only the version string tells them apart
// ('11.4.13-MariaDB-ubu2404'; MariaDB 10 behind a replication proxy prepends '5.5.5-').
function mysqlServerLabel(version: string): string {
  if (!/mariadb/i.test(version)) return mysqlLabel(version);
  const stripped = version.startsWith('5.5.5-') ? version.slice(6) : version;
  const match = stripped.match(/^(\d+(?:\.\d+)*)/) ?? stripped.match(/(\d+(?:\.\d+)+)/);
  return match ? `MariaDB ${match[1]}` : 'MariaDB';
}

export const mysqlTerminology: DialectTerminology = {
  ...defaultTerminology,
  serverLabel: mysqlServerLabel
};

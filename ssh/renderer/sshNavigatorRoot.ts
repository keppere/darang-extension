import type { NavigatorRootDef } from '@host/renderer/navigatorRoots';
import { openSshTab } from './openSshTab';
import { sshHostMenu, sshRootMenu } from './sshHostMenu';

/** The navigator's SSH root: a click on a host opens a terminal on it. */
export const sshNavigatorRoot: NavigatorRootDef = {
  open: hostId => !!openSshTab(hostId),
  itemMenu: sshHostMenu,
  rootMenu: sshRootMenu
};

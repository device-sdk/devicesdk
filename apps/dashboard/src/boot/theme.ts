import { IconSet } from 'quasar';
import { mapIcon } from '@/lib/icons';
import { applyTheme, savedTheme } from '@/lib/theme';

export default () => {
  IconSet.iconMapFn = mapIcon;
  applyTheme(savedTheme());
};

import { computed, inject, provide, type InjectionKey, type Ref } from 'vue';
import type { ProjectRole } from '@/services/api.service';

const KEY: InjectionKey<Ref<ProjectRole | undefined>> = Symbol('project-role');

const rights = (role: Ref<ProjectRole | undefined> | undefined) => ({
  /** Not only `view`: may change the project and control its devices. */
  canEdit: computed(() => role?.value !== 'view'),
  /** May delete, share, and manage webhooks. */
  isOwner: computed(() => (role?.value ?? 'owner') === 'owner'),
});

/** For the page that loads the project: tells the role to the parts inside it. */
export function provideProjectRole(role: Ref<ProjectRole | undefined>) {
  provide(KEY, role);
  return rights(role);
}

/** What the user may do in this project. The server checks it too. */
export const useProjectRole = () => rights(inject(KEY, undefined));

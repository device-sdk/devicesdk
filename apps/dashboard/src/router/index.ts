import {
  createMemoryHistory,
  createRouter,
  createWebHashHistory,
  createWebHistory,
} from 'vue-router';
import { Notify } from 'quasar';
import routes from './routes';
import { useAuthStore } from '@/stores/auth';
import { isAllowedRedirectUrl } from '@/lib/redirect';

export default function () {
  const createHistory = process.env.SERVER
    ? createMemoryHistory
    : process.env.VUE_ROUTER_MODE === 'history'
      ? createWebHistory
      : createWebHashHistory;

  const Router = createRouter({
    scrollBehavior: () => ({ left: 0, top: 0 }),
    routes,

    // Leave this as is and make changes in quasar.conf.js instead!
    // quasar.conf.js -> build -> vueRouterMode
    // quasar.conf.js -> build -> publicPath
    history: createHistory(process.env.VUE_ROUTER_BASE),
  });

  Router.beforeEach(async (to, from, next) => {
    const authStore = useAuthStore();

    // Resolve auth exactly once, and re-probe after a network failure: a
    // probe that failed because the server was unreachable leaves
    // initialized=true with user=null, so without this retry every private
    // navigation would be stuck at next(false) until a full reload.
    if (!authStore.initialized || authStore.networkError) {
      await authStore.fetchUser(15_000);
    }

    const isPublic = to.meta.public === true;
    const isAuthenticated = authStore.isAuthenticated;

    if (isPublic) {
      if (isAuthenticated && to.path === '/login') {
        // An authenticated user who lands on /login (e.g. via a stale
        // bookmark with ?redirect_uri=) is bounced to their destination
        // instead of the home page, matching what LoginPage does for
        // anonymous users after they sign in.
        const redirectUri = to.query.redirect_uri;
        if (typeof redirectUri === 'string' && isAllowedRedirectUrl(redirectUri)) {
          window.location.href = redirectUri;
        } else {
          next('/');
        }
      } else {
        next();
      }
    } else {
      if (!isAuthenticated) {
        if (authStore.networkError) {
          // The auth probe failed because the server was unreachable - that
          // is not a sign-out. Don't bounce to /login (which would present
          // the outage as bad credentials); hold the navigation and tell the
          // user to retry.
          Notify.create({
            type: 'warning',
            message:
              'Unable to reach the server. Check your connection and try again.',
            // A held navigation cannot be resumed in place; reloading re-runs
            // the auth probe and lands on the requested page once the server
            // is back.
            actions: [
              {
                label: 'Retry',
                color: 'white',
                handler: () => window.location.reload(),
              },
            ],
          });
          next(false);
        } else {
          next('/login');
        }
      } else {
        next();
      }
    }
  });

  // Keep the document title in sync with the active route so browser tabs,
  // history entries, and screen-reader announcements are distinguishable
  // instead of all reading "DeviceSDK".
  Router.afterEach((to) => {
    const { projectId, deviceId, tab } = to.params as Record<string, string | undefined>;
    const title = [tab, deviceId ?? projectId ?? to.meta.title].filter(Boolean).join(' · ');
    document.title = title ? `${title} · DeviceSDK` : 'DeviceSDK';
  });

  return Router;
}

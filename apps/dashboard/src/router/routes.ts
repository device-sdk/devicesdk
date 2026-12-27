import type { RouteRecordRaw } from 'vue-router';

const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    component: () => import('pages/LoginPage.vue'),
    meta: { public: true, title: 'Sign in' },
  },
  {
    path: '/terms',
    component: () => import('pages/TermsPage.vue'),
    meta: { public: true, title: 'Terms of Service' },
  },
  {
    path: '/',
    component: () => import('layouts/MainLayout.vue'),
    redirect: '/projects',
    children: [
      { path: 'projects', component: () => import('pages/ProjectsPage.vue'), meta: { title: 'Projects' } },
      {
        path: 'projects/:projectId/:tab(panel|devices|analytics|firmware|env|settings)?',
        component: () => import('pages/ProjectDetailsPage.vue'),
        meta: { title: 'Project' },
      },
      {
        path: 'projects/:projectId/devices/:deviceId/:tab(control|metrics|state|alerts|storage|script|versions|logs|settings)?',
        component: () => import('pages/DeviceDetailsPage.vue'),
        meta: { title: 'Device' },
      },
      { path: 'gallery', component: () => import('pages/GalleryPage.vue'), meta: { title: 'Gallery' } },
      { path: 'gallery/:exampleId', component: () => import('pages/ExamplePage.vue'), meta: { title: 'Gallery' } },
      { path: 'tokens', component: () => import('pages/TokensPage.vue'), meta: { title: 'API Tokens' } },
      { path: 'account', component: () => import('pages/AccountPage.vue'), meta: { title: 'Settings' } },
    ],
  },

  // Always leave this as last one,
  // but you can also remove it
  {
    path: '/:catchAll(.*)*',
    component: () => import('pages/ErrorNotFound.vue'),
    meta: { title: 'Page not found' },
  },
];

export default routes;

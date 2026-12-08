import 'reflect-metadata';

export const DASHBOARD_FUNCTION = 'custom:dashboard_function';

// Marks a provider method the dashboard may run by name through
// POST /third-party/function/:id/:functionName. That route passes the
// organisation's decrypted API key as the first argument, so a method is
// reachable only when it says so here (upstream 6e0a37db9): a new method on a
// provider is not callable until someone decides it should be.
export function DashboardFunction() {
  return function (target: object, propertyKey: string | symbol) {
    Reflect.defineMetadata(DASHBOARD_FUNCTION, true, target, propertyKey);
  };
}

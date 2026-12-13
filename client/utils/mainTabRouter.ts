import type { ComponentProps } from 'react';
import type { Tabs } from 'expo-router';
import type { ParamListBase, TabNavigationState } from 'expo-router/react-navigation';

type MainTabState = TabNavigationState<ParamListBase>;
type TabRouterOverride = NonNullable<ComponentProps<typeof Tabs>['UNSTABLE_router']>;

// Expo 的 history 会把再次访问的工作台移到末尾。只保留最后一次回到
// 工作台之后的访问记录，直接打开其他标签时也要有工作台可退。
function withHomeRoot(state: MainTabState): MainTabState {
  const home = state.routes.find(route => route.name === 'index');
  const current = state.routes[state.index];
  if (!home || !current) return state;

  const history = state.history ?? [];
  const start = history.findLastIndex(entry => entry.key === home.key);
  if (start === 0 && history.at(-1)?.key === current.key) return state;

  const next: MainTabState['history'] = [{ type: 'route', key: home.key }];
  if (current.key !== home.key) {
    const recent = history.slice(start + 1).filter(entry => entry.key !== current.key);
    next.push(...recent, { type: 'route', key: current.key });
  }
  return { ...state, history: next };
}

// 保留原路由的去重、参数和页面实例。只处理主标签，不接管系统返回键。
export const mainTabRouter: TabRouterOverride = router => ({
  getRehydratedState(state, options) {
    return withHomeRoot(router.getRehydratedState(state, options));
  },
  getStateForRouteFocus(state, key) {
    return withHomeRoot(router.getStateForRouteFocus(state, key));
  },
  getStateForAction(state, action, options) {
    // 先兼容旧会话仅剩单据的情况，确保 canGoBack 和实际返回结果一致。
    const next = router.getStateForAction(withHomeRoot(state), action, options);
    // 未处理的动作交回上层，部分 RESET 状态留给 getRehydratedState 补齐。
    return next?.stale === false ? withHomeRoot(next) : next;
  },
});

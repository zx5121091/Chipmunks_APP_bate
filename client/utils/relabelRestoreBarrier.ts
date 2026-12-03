let activeOperations = 0;
let restoreToken: symbol | null = null;

export function beginRelabelOperation(): () => void {
  if (restoreToken) throw new Error('数据库正在恢复，请恢复并重启应用后再改标');
  activeOperations++;
  return () => { activeOperations--; };
}

/** Hold through database replacement, or until app restart after a successful restore. */
export function beginRelabelRestoreBarrier(): () => void {
  if (restoreToken) throw new Error('数据库正在恢复，请等待当前操作完成');
  if (activeOperations) throw new Error('改标任务仍在处理，请等本次提交结束后再恢复数据库');
  const token = Symbol();
  restoreToken = token;
  return () => {
    if (restoreToken === token) restoreToken = null;
  };
}

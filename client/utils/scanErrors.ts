// 作业页明确给出错误类型和下一步。只负责文案，不决定是否暂停、能否重扫或是否播报。
const scanError = (title: string, detail: string) => [detail, 'error', title] as const;

export const scanErrors = {
  noRule: scanError('未匹配解析规则', '请核对标签，或到设置中检查规则'),
  noModel: scanError('未识别到型号', '请核对标签和型号字段'),
  invalidQuantity: scanError('二维码数量无效', '请核对数量后重新扫描'),
};

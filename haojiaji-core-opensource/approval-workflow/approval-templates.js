'use strict';

// Reference template library. Creating from a template persists an ordinary
// draft; nothing here is a special runtime type.
const APPROVAL_CATEGORIES = ['全部', '考勤管理', '财务管理', '人事管理', '采购管理', '法务管理', '行政管理', '电商管理', '门店管理', '项目管理', '客户管理', '生产管理'];
const node = (id, title, type = 'approval') => ({ id, title, type, assigneeMode: 'submitter', memberIds: [], ...(type === 'approval' ? { approvalMode: 'all' } : {}) });

function config(fields) {
  return { fields, nodes: [node('approve_1', '负责人审批')], submitMemberIds: [], submitCcIds: [], completeCcIds: [], allowAutomaticApproval: false };
}
const F = {
  text: (id, title, required = false, placeholder = '') => ({ id, title, type: 'text', required, ...(placeholder ? { placeholder } : {}) }),
  textarea: (id, title, required = false, placeholder = '') => ({ id, title, type: 'textarea', required, ...(placeholder ? { placeholder } : {}) }),
  amount: (id, title, required = false) => ({ id, title, type: 'amount', required }),
  number: (id, title, required = false) => ({ id, title, type: 'number', required }),
  date: (id, title, required = false) => ({ id, title, type: 'date', required }),
  select: (id, title, options, required = false) => ({ id, title, type: 'select', options, required }),
  member: (id, title, required = false) => ({ id, title, type: 'member', required }),
  phone: (id, title, required = false) => ({ id, title, type: 'phone', required }),
  location: (id, title, required = false) => ({ id, title, type: 'location', required }),
  media: (id, title, required = false) => ({ id, title, type: 'media', required }),
  attachments: (id, title, required = false) => ({ id, title, type: 'attachments', required }),
};
const TEMPLATES = [
  { key: 'tpl_expense', name: '费用报销', description: '差旅费、团建费等各类报销', category: '财务管理', icon: '费', tone: 'blue',
    config: config([F.select('expense_type', '费用类型', ['差旅费', '交通费', '餐饮费', '办公费', '团建费', '其他'], true), F.amount('amount', '报销金额', true), F.date('occurred_date', '费用发生日期', true), F.textarea('reason', '费用说明', true, '请说明费用用途'), F.attachments('receipts', '发票附件')]) },
  { key: 'tpl_leave', name: '请假', description: '发起各类请假、调休申请', category: '考勤管理', icon: '假', tone: 'green',
    config: config([F.select('leave_type', '请假类型', ['年假', '事假', '病假', '调休', '婚假', '产假', '其他'], true), F.date('start_date', '开始日期', true), F.date('end_date', '结束日期', true), F.number('days', '请假天数', true), F.textarea('reason', '请假事由', true), F.media('proof', '证明附件')]) },
  { key: 'tpl_purchase', name: '采购申请', description: '各类办公、活动用品采购', category: '采购管理', icon: '采', tone: 'orange',
    config: config([F.textarea('items', '采购物品清单', true, '每行填写物品名称、规格与数量'), F.amount('amount', '采购预算金额', true), F.date('need_date', '期望到货日期', true), F.text('vendor', '意向供应商'), F.textarea('reason', '采购说明', true), F.attachments('quotes', '报价附件')]) },
  { key: 'tpl_payment', name: '付款申请', description: '现金、支票等各类（对公）付款申请', category: '财务管理', icon: '付', tone: 'purple',
    config: config([F.text('payee', '收款单位', true), F.amount('amount', '付款金额', true), F.date('pay_date', '期望付款日期', true), F.textarea('reason', '付款事由', true), F.attachments('contract', '合同或发票附件')]) },
  { key: 'tpl_travel', name: '出差申请', description: '国内外出差申请', category: '考勤管理', icon: '差', tone: 'blue',
    config: config([F.location('destination', '出差地点', true), F.date('start_date', '开始日期', true), F.date('end_date', '结束日期', true), F.textarea('reason', '出差事由', true), F.amount('budget', '预计费用')]) },
  { key: 'tpl_out', name: '外出', description: '发起外出申请', category: '考勤管理', icon: '外', tone: 'orange',
    config: config([F.text('reason', '外出事由', true), F.location('destination', '外出地点', true), F.date('start_date', '开始日期', true), F.date('end_date', '结束日期', true)]) },
  { key: 'tpl_overtime', name: '加班', description: '发起加班申请', category: '考勤管理', icon: '加', tone: 'green',
    config: config([F.date('overtime_date', '加班日期', true), F.text('start_time', '开始时间', true, '例如 18:30'), F.text('end_time', '结束时间', true, '例如 21:30'), F.number('hours', '加班时长（小时）', true), F.textarea('reason', '加班事由', true)]) },
  { key: 'tpl_contract', name: '合同申请', description: '用于合同签订申请', category: '法务管理', icon: '合', tone: 'purple',
    config: config([F.text('contract_name', '合同名称', true), F.text('counterparty', '合同相对方', true), F.amount('amount', '合同金额', true), F.date('sign_date', '拟定签订日期', true), F.textarea('reason', '合同说明', true), F.attachments('contract', '合同附件')]) },
  { key: 'tpl_project', name: '立项申请', description: '用于项目立项申请', category: '项目管理', icon: '项', tone: 'blue',
    config: config([F.text('project_name', '项目名称', true), F.member('owner', '项目负责人', true), F.amount('budget', '项目预算', true), F.date('start_date', '计划开始日期', true), F.date('end_date', '计划结束日期', true), F.textarea('reason', '立项说明', true)]) },
  { key: 'tpl_general', name: '通用审批', description: '适用于各类日常事项申请', category: '行政管理', icon: '通', tone: 'blue',
    config: config([F.text('title', '申请事项', true), F.textarea('reason', '申请说明', true), F.attachments('attachments', '附件')]) },
  { key: 'tpl_advance', name: '备用金申请', description: '申请预支备用金、申请借款', category: '财务管理', icon: '备', tone: 'orange',
    config: config([F.amount('amount', '申请金额', true), F.date('return_date', '预计归还日期', true), F.textarea('reason', '备用金用途', true), F.attachments('attachments', '附件')]) },
  { key: 'tpl_onboard', name: '入职申请', description: '办理新成员入职', category: '人事管理', icon: '入', tone: 'green',
    config: config([F.text('name', '新成员姓名', true), F.phone('phone', '联系电话', true), F.date('onboard_date', '计划入职日期', true), F.select('role', '岗位', ['管理者', '成员', '只读成员'], true), F.textarea('note', '备注')]) },
  { key: 'tpl_resign', name: '离职', description: '办理成员离职与工作交接', category: '人事管理', icon: '离', tone: 'red',
    config: config([F.date('resign_date', '离职日期', true), F.textarea('reason', '离职原因', true), F.textarea('handover', '工作交接说明', true)]) },
];
function list() {
  return TEMPLATES.map(({ key, name, description, category, icon, tone, config: value }) => ({
    key, name, description, category, icon, tone,
    config: { ...value, fields: value.fields.map(field => ({ ...field, ...(field.options ? { options: field.options.slice() } : {}) })), nodes: value.nodes.map(node => ({ ...node, memberIds: [] })) },
  }));
}
module.exports = { list, categories: APPROVAL_CATEGORIES, TEMPLATES };

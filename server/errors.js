/** 类型化业务错误：客户端只看到 code/message，不暴露堆栈或内部细节 */
class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const Errors = {
  badRequest: (msg = '请求参数不合法') => new AppError(400, 'BAD_REQUEST', msg),
  unauthorized: (msg = '请先登录') => new AppError(401, 'UNAUTHORIZED', msg),
  forbidden: (msg = '没有操作权限') => new AppError(403, 'FORBIDDEN', msg),
  notFound: (msg = '资源不存在') => new AppError(404, 'NOT_FOUND', msg),
  conflict: (msg = '资源已存在') => new AppError(409, 'CONFLICT', msg),
  internal: (msg = '服务暂时不可用') => new AppError(500, 'INTERNAL', msg),
};

module.exports = { AppError, Errors };

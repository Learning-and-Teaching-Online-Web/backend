"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CourseServiceError = void 0;
class CourseServiceError extends Error {
    statusCode;
    constructor(statusCode, message) {
        super(message);
        this.name = 'CourseServiceError';
        this.statusCode = statusCode;
    }
}
exports.CourseServiceError = CourseServiceError;

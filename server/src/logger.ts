import pino from 'pino'; //pino is a logger library for Node.js that is fast and low overhead. It provides a simple API for logging messages with different levels of severity, such as info, warn, error, and debug. Pino also supports structured logging, which allows you to log JSON objects instead of plain text messages. This can be useful for analyzing logs and extracting useful information from them.
//Pino natively serializes HTTP and standard JavaScript errors when they are passed under the err key

import { env } from './env';

// function to create configuration for serializing errors in the logger. It takes an error object as input and returns a serialized version of the error with relevant properties such as name, message, status, and stack trace. The message is limited to a maximum number of characters defined in the environment variables to prevent excessively long log entries.
// Example: RequestError { status: 422, message: "Validation Failed", request: { body: "...client code..." } }
//          -> { name: "HttpError", message: "Validation Failed", status: 422, stack: "..." }
function serializeError(err: unknown) {
    if(!(err instanceof Error)) return  { message: String(err).slice(0, env.ERROR_MAX_CHARS) };
    const status = (err as { status?: number }).status; // Extract the status property from the error object, if it exists
    return {
        name: err.name,
        message: err.message.slice(0, env.ERROR_MAX_CHARS), // Limit the error message to a maximum number of characters defined in the environment variables
        ...(status !== undefined && { status }), // If the status property exists, include it in the serialized error object
        stack: err.stack,
    };
}

// Example: log.info({ prNumber: 7 }, "Review queued") -> {"level":30,"time":...,"prNumber":7,"msg":"Review queued"}
export const log = pino ({
    level:env.LOG_LEVEL, // Set the log level based on the environment variable LOG_LEVEL
    serializers: { err: serializeError }, // Use the serializeError function to serialize errors before logging them
    transport:  env.ENVIRONMENT === 'development' ? { target: 'pino-pretty', options: { colorize: true } } : undefined, // If the environment is development, use pino-pretty to format the logs with colors for better readability
})
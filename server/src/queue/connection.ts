import IORedis from 'ioredis';
import { env } from '../env';

export const connection = env.ENVIRONMENT === "development" || env.ENVIRONMENT === "test"
  ? new IORedis("redis://localhost:" + env.RedisPort , {
    maxRetriesPerRequest: null,
  })  : new IORedis(env.RedisPort, { host: "redis" , maxRetriesPerRequest: null, });


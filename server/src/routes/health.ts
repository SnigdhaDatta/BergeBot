import { Hono } from 'hono'
const health = new Hono();

health.get('/', (c) => c.text('Server is running successfully!'))

export default health;
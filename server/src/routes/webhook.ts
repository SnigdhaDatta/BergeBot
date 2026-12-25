import { Hono } from 'hono'
import { ghApp } from '../github/app';
const webhook = new Hono();

//post req route for reciving webhook events from github. The route is /webhook and the method is POST. The route is protected by a secret that is set in the github app settings. The secret is used to verify that the request is coming from github and not from a malicious actor. The secret is set in the github app settings and is also set in the env file. The secret is used to verify the signature of the request. The signature is sent in the header of the request and is verified using the secret. If the signature is valid, the request is processed and the event is emitted. If the signature is invalid, the request is rejected and a 401 Unauthorized response is sent back to github.
webhook.post('/', async(c)=> {
    // Extract the required headers from the incoming request
    const signature = c.req.header('x-hub-signature-256'); //the signtaure sent, signature is basically the webhook secreat and the payload hashed together using sha256 algorithm and sent along with body through payload
    const id = c.req.header('X-GitHub-Delivery'); //the unique id of the webhook event
    const event_name= c.req.header('X-GitHub-Event'); //the type of the event sent i.e the event_name by github whether its pull request or issue opend or any other

    //if any of these required headers aint present in the payload of gihub webhook it means its not a genuine api call that is from github only hence we will return 400
    if(!signature || !id || !event_name){
        return c.text('Missing required headers', 400);
    }

    const payload = await c.req.text(); //the raw payload of the webhook event sent by github
    try{
        //         what acfually happens 
        //         verifyAndReceive({ id, name, payload, signature })

        // 1. verify:   secret + payload ──hash──> nijer signature
        //              nijer signature == header er signature ?
        //                 na → reject (401), receive hoy na
        //                 ha → agaye jao and execute the receive function

        // 2. receive:  payload text ──> object (parse)
        //              now if it find same event name in the list of events in teh app.ts file, it will call that handler and pass this whole {id, name, payload} object to that handler function. If it does not find any event name in the list of events in teh app.ts file, it will ignore the event and do nothing.
        //              handler ke call kore, { id, name, payload } dey
        await ghApp.webhooks.verifyAndReceive({
            id,
            name: event_name as any,
            payload,
            signature
        });
        return c.text('Webhook event received and processed successfully', 200);
    }
    catch(error){
        return c.text("Invalid signature or error processing webhook event", 401);
    }
})



export default webhook;
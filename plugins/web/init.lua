-- Static UI only: the page authenticates with the host session cookie
-- (`mare web url` -> /?token=... -> cookie) and speaks JSON-RPC on /rpc.
-- dist/ is built from app/ and only exists on release tags.
return {
	name = "web-ui",
	web = { dir = "dist", prefix = "/ui", index = "index.html", fallback = "index.html" },
}

-- Static UI at /ui and optional authenticated GET/HEAD / -> /ui/ convenience
-- redirect when acting as the default web shell and the root route is unowned.
-- (`mare --web` + `?token=...` or `mare web url` -> /?token=... -> cookie)
-- authenticates in mare's HTTP layer before any registered route runs; this
-- handler never reads or logs tokens.
-- dist/ and web-build.json are built from app/ and published on release tags.
return {
	name = "web-ui",
	web = {
		dir = "dist",
		prefix = "/ui",
		index = "index.html",
		fallback = "index.html",
		build_manifest = "web-build.json",
	},
	config_schema = {
		default_shell = {
			type = "boolean",
			default = true,
			desc = "Register an authenticated GET/HEAD / -> /ui/ redirect when the root route is unowned.",
		},
	},
	apply = function(ctx, cfg)
		if cfg and cfg.default_shell == false then
			return
		end
		ctx:inject({ "webserver" }, function(sub)
			local ws = sub.webserver
			local ok_list, listed = pcall(function()
				return ws:list_routes()
			end)
			if not ok_list or type(listed) ~= "table" then
				return
			end
			local has_get = false
			local has_head = false
			for _, route in ipairs(listed.data or {}) do
				if route.path == "/" then
					if route.method == "GET" or route.method == "ANY" then
						has_get = true
					end
					if route.method == "HEAD" or route.method == "ANY" then
						has_head = true
					end
				end
			end
			local function redirect_to_ui()
				return {
					status = 303,
					headers = {
						["location"] = "/ui/",
						["cache-control"] = "no-store",
					},
					body = "",
				}
			end
			if not has_get then
				pcall(function()
					ws:register_route("/", {
						method = "GET",
						handle = redirect_to_ui,
					})
				end)
			end
			if not has_head then
				pcall(function()
					ws:register_route("/", {
						method = "HEAD",
						handle = redirect_to_ui,
					})
				end)
			end
		end)
	end,
}

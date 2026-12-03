local external = service
local provider = acquire()
external.install(provider)
local result = observe(provider)
return result

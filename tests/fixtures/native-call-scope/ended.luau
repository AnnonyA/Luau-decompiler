local external = service
do
    local provider = acquire()
    external.install(provider)
end
local result = observe()
return result

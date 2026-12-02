local function create()
    local API = {}
    function API.sample(point)
        return point.X, point.Y
    end
    function API:count()
        return self.total
    end
    function API.unused(self, result)
        return result
    end
    return API
end
return create

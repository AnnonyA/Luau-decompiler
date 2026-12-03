local shared = {}
local function createFor(flag)
    local env=setmetatable({
        script={Parent={Parent={Shared=shared}}},
        require=function(x)
            assert(x==shared)
            return {ReactFeatureFlags={enableReentrantSafeSignals=flag}}
        end,
    }, {__index=getfenv()})
    return loadFixture("signal", env)()
end
local legacy=createFor(false)
local make=createFor(true)
do
    local subscribe, fire=legacy()
    local count=0
    local off=subscribe(function(...)
        local p=table.pack(...)
        assert(p.n==4 and p[1]==1 and p[2]==nil and p[3]=="legacy" and p[4]==nil)
        count+=1
    end)
    fire(1,nil,"legacy",nil)
    off()
    fire("ignored")
    assert(count==1 and not pcall(off) and not pcall(subscribe, {}))
    print("legacy", count)
end
do
    local subscribe,fire=make()
    local old,added=0,0
    for i=1,20 do
        subscribe(function(n)
            old+=1
            if n==1 and i==1 then
                for j=1,50 do
                    subscribe(function()
                        assert(j>0)
                        added+=1
                    end)
                end
            end
        end)
    end
    fire(1)
    local first=old+added
    assert(first==20 and added==0)
    old=0
    fire(2)
    assert(old==20 and added==50)
    print("pending",first,old+added)
end
do
    local subscribe,fire=make()
    local late,entry,nested=0,0,false
    subscribe(function(...)
        local p=table.pack(...)
        assert(p.n==4 and p[1]=="nested" and p[2]==nil and p[3]==7 and p[4]==nil)
        entry+=1
        if not nested then
            nested=true
            subscribe(function() late+=1 end)
            fire(...)
        end
    end)
    fire("nested",nil,7,nil)
    assert(entry==2 and late==0)
    fire("nested",nil,7,nil)
    assert(entry==3 and late==1)
    print("reentrant",entry,late)
end
do
    local subscribe,fire=make()
    local err={}
    local calls=0
    local off=subscribe(function(...)
        local p=table.pack(...)
        assert(p.n==4 and p[1]=="throw" and p[2]==nil and p[3]==9 and p[4]==nil)
        subscribe(function(...)
            local q=table.pack(...)
            assert(q.n==4 and q[1]=="resume" and q[2]==nil and q[3]==10 and q[4]==nil)
            calls+=1
        end)
        error(err,0)
    end)
    local ok,data=pcall(fire,"throw",nil,9,nil)
    assert(not ok and data==err and calls==0)
    off()
    fire("resume",nil,10,nil)
    assert(calls==1)
    print("throw",calls,data==err)
end

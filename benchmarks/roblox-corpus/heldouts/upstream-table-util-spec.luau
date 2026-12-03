return function(root, require, emit, ctx)
    local s = ctx.services
    local server=ctx.newInstance("Folder","ServerScriptService")
    s.ServerScriptService=server
    local provider=ctx.newInstance("Folder","TestRunner",server)
    ctx.link(provider,"Test",root.ci.Test)
    local escapes={['"']='\\"',['\\']='\\\\',['\n']='\\n',['\r']='\\r',['\t']='\\t',['\b']='\\b',['\f']='\\f'}
    local back={['"']='"',['\\']='\\',['/']='/',n='\n',r='\r',t='\t',b='\b',f='\f'}
    local function quoted(x)
        assert(type(x)=="string","only string maps supported in headless JSON witness")
        return '"' .. (x:gsub('[%c"\\]',function(c) return assert(escapes[c],"unsupported JSON byte") end)) .. '"'
    end
    function s.HttpService:JSONEncode(map)
        local keys,out = {},{}
        for k in pairs(map) do table.insert(keys,k) end
        table.sort(keys)
        for _,k in keys do table.insert(out,quoted(k)..":"..quoted(map[k])) end
        return "{"..table.concat(out,",").."}"
    end
    function s.HttpService:JSONDecode(text)
        local cursor=1
        local function ws()
            while string.find(" \t\r\n",text:sub(cursor,cursor),1,true) and cursor<=#text do cursor+=1 end
        end
        local function read()
            ws();assert(text:sub(cursor,cursor)=='"',"expected JSON string");cursor+=1
            local bytes={}
            while cursor<=#text do
                local ch=text:sub(cursor,cursor);cursor+=1
                if ch=='"' then return table.concat(bytes) end
                if ch=='\\' then
                    ch=assert(back[text:sub(cursor,cursor)],"unsupported JSON escape");cursor+=1
                else assert(not ch:find("%c"),"unexpected unescaped control in JSON") end
                table.insert(bytes,ch)
            end
            error("unterminated JSON string")
        end
        ws();assert(text:sub(cursor,cursor)=="{");cursor+=1;ws()
        local map={}
        if text:sub(cursor,cursor)~="}" then
            while true do
                local key=read();ws();assert(text:sub(cursor,cursor)==":");cursor+=1
                map[key]=read();ws()
                if text:sub(cursor,cursor)=="}" then break end
                assert(text:sub(cursor,cursor)==",");cursor+=1
            end
        end
        cursor+=1;ws();assert(cursor>#text)
        return map
    end
    local Test=require(root.ci.Test)
    local result=Test.run({root.modules["table-util"]})
    assert(result)
    emit("tableutil.specs",result.AllPass,result.Output)
end

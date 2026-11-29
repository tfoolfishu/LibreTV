// 改进的API请求处理函数

// 详情页与 CMS 接口的时间上限。
// 实测有些站点的 HTML 详情页要 40 秒以上（模板重、查询多），
// 但它的 CMS JSON 接口往往 1-3 秒就返回，所以两边并行、HTML 限时比较短。
const HTML_DETAIL_TIMEOUT = 5000;
const JSON_DETAIL_TIMEOUT = 8000;

async function handleApiRequest(url) {
    const customApi = url.searchParams.get('customApi') || '';
    const customDetail = url.searchParams.get('customDetail') || '';
    const source = url.searchParams.get('source') || 'heimuer';
    
    try {
        if (url.pathname === '/api/search') {
            const searchQuery = url.searchParams.get('wd');
            if (!searchQuery) {
                throw new Error('缺少搜索参数');
            }
            
            // 验证API和source的有效性
            if (source === 'custom' && !customApi) {
                throw new Error('使用自定义API时必须提供API地址');
            }
            
            if (!API_SITES[source] && source !== 'custom') {
                throw new Error('无效的API来源');
            }
            
            const apiUrl = customApi
                ? `${customApi}${API_CONFIG.search.path}${encodeURIComponent(searchQuery)}`
                : `${API_SITES[source].api}${API_CONFIG.search.path}${encodeURIComponent(searchQuery)}`;
            
            // 添加超时处理
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 10000);
            
            try {
                // 添加鉴权参数到代理URL
                const proxiedUrl = await window.ProxyAuth?.addAuthToProxyUrl ? 
                    await window.ProxyAuth.addAuthToProxyUrl(PROXY_URL + encodeURIComponent(apiUrl)) :
                    PROXY_URL + encodeURIComponent(apiUrl);
                    
                const response = await fetch(proxiedUrl, {
                    headers: API_CONFIG.search.headers,
                    signal: controller.signal
                });
                
                clearTimeout(timeoutId);
                
                if (!response.ok) {
                    throw new Error(`API请求失败: ${response.status}`);
                }
                
                const data = await response.json();
                
                // 检查JSON格式的有效性
                if (!data || !Array.isArray(data.list)) {
                    throw new Error('API返回的数据格式无效');
                }
                
                // 添加源信息到每个结果
                data.list.forEach(item => {
                    item.source_name = source === 'custom' ? '自定义源' : API_SITES[source].name;
                    item.source_code = source;
                    // 对于自定义源，添加API URL信息
                    if (source === 'custom') {
                        item.api_url = customApi;
                    }
                });
                
                return JSON.stringify({
                    code: 200,
                    list: data.list || [],
                });
            } catch (fetchError) {
                clearTimeout(timeoutId);
                throw fetchError;
            }
        }

        // 详情处理
        if (url.pathname === '/api/detail') {
            const id = url.searchParams.get('id');
            const sourceCode = url.searchParams.get('source') || 'heimuer'; // 获取源代码
            
            if (!id) {
                throw new Error('缺少视频ID参数');
            }
            
            // 验证ID格式 - 只允许数字和有限的特殊字符
            if (!/^[\w-]+$/.test(id)) {
                throw new Error('无效的视频ID格式');
            }

            // 验证API和source的有效性
            if (sourceCode === 'custom' && !customApi) {
                throw new Error('使用自定义API时必须提供API地址');
            }
            
            if (!API_SITES[sourceCode] && sourceCode !== 'custom') {
                throw new Error('无效的API来源');
            }

            // 对于有detail参数的源，都使用特殊处理方式
            if (sourceCode !== 'custom' && API_SITES[sourceCode].detail) {
                return await handleSpecialSourceDetail(id, sourceCode);
            }
            
            // 如果是自定义API，并且传递了detail参数，尝试特殊处理
            // 优先 customDetail
            if (sourceCode === 'custom' && customDetail) {
                return await handleCustomApiSpecialDetail(id, customDetail);
            }
            if (sourceCode === 'custom' && url.searchParams.get('useDetail') === 'true') {
                return await handleCustomApiSpecialDetail(id, customApi);
            }
            
            return JSON.stringify(await fetchEpisodesFromApi(id, sourceCode, customApi));
        }

        throw new Error('未知的API路径');
    } catch (error) {
        console.error('API处理错误:', error);
        return JSON.stringify({
            code: 400,
            msg: error.message || '请求处理失败',
            list: [],
            episodes: [],
        });
    }
}

// 从 CMS 剧集数据中提取播放地址
// 兼容两种 vod_play_url 格式：
//   1) 「第01集$https://xxx/index.m3u8#第02集$...」——标题 + 地址
//   2) 「https://xxx/index.m3u8#https://...」——直接给地址（部分采集站用这种）
// 第二种如果按旧逻辑只取 split('$')[1] 会得到空字符串，
// 结果就是「能搜到资源、点开却提示未找到播放资源」。
function extractEpisodesFromVod(videoDetail) {
    if (!videoDetail) return [];
    
    let episodes = [];
    
    if (videoDetail.vod_play_url) {
        // 分割不同播放源
        const playSources = String(videoDetail.vod_play_url).split('$$$');
        
        // 提取第一个播放源的集数（通常为主要源）
        if (playSources.length > 0) {
            const mainSource = playSources[0];
            const episodeList = mainSource.split('#');
            
            // 从每个集数中提取URL
            episodes = episodeList.map(ep => {
                const parts = ep.split('$');
                if (parts.length > 1) {
                    // 「标题$地址」格式：地址在第二段
                    const url = (parts[1] || '').trim();
                    if (/^https?:\/\//i.test(url)) return url;
                    // 兜底：取最后一段
                    return (parts[parts.length - 1] || '').trim();
                }
                // 裸地址格式
                return (parts[0] || '').trim();
            }).filter(url => url && /^https?:\/\//i.test(url));
        }
    }
    
    // 如果没有找到播放地址，尝试使用正则表达式查找m3u8链接
    if (episodes.length === 0 && videoDetail.vod_content) {
        const matches = videoDetail.vod_content.match(M3U8_PATTERN) || [];
        episodes = matches.map(link => link.replace(/^\$/, ''));
    }
    
    return episodes;
}

// 给 Promise 加超时上限
function withTimeout(promise, ms, label = '请求') {
    let timer = null;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + '超时')), ms);
    });
    return Promise.race([promise, timeout]).finally(() => {
        if (timer) clearTimeout(timer);
    });
}

// 通过 CMS JSON 接口获取剧集列表
// 这是最通用的取剧集方式：与搜索接口同源，不依赖站点前端模板
async function fetchEpisodesFromApi(id, sourceCode, customApi = '') {
    const detailUrl = customApi
        ? `${customApi}${API_CONFIG.detail.path}${id}`
        : `${API_SITES[sourceCode].api}${API_CONFIG.detail.path}${id}`;
    
    // 添加超时处理
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);
    
    try {
        // 添加鉴权参数到代理URL
        const proxiedUrl = await window.ProxyAuth?.addAuthToProxyUrl ? 
            await window.ProxyAuth.addAuthToProxyUrl(PROXY_URL + encodeURIComponent(detailUrl)) :
            PROXY_URL + encodeURIComponent(detailUrl);
            
        const response = await fetch(proxiedUrl, {
            headers: API_CONFIG.detail.headers,
            signal: controller.signal
        });
        
        clearTimeout(timeoutId);
        
        if (!response.ok) {
            throw new Error(`详情请求失败: ${response.status}`);
        }
        
        // 解析JSON
        const data = await response.json();
        
        // 检查返回的数据是否有效
        if (!data || !data.list || !Array.isArray(data.list) || data.list.length === 0) {
            throw new Error('获取到的详情内容无效');
        }
        
        // 获取第一个匹配的视频详情
        const videoDetail = data.list[0];
        
        // 提取播放地址
        const episodes = extractEpisodesFromVod(videoDetail);
        
        return {
            code: 200,
            episodes: episodes,
            detailUrl: detailUrl,
            videoInfo: {
                title: videoDetail.vod_name,
                cover: videoDetail.vod_pic,
                desc: videoDetail.vod_content,
                type: videoDetail.type_name,
                year: videoDetail.vod_year,
                area: videoDetail.vod_area,
                director: videoDetail.vod_director,
                actor: videoDetail.vod_actor,
                remarks: videoDetail.vod_remarks,
                // 添加源信息
                source_name: sourceCode === 'custom' ? '自定义源' : API_SITES[sourceCode].name,
                source_code: sourceCode
            }
        };
    } catch (fetchError) {
        clearTimeout(timeoutId);
        throw fetchError;
    }
}

// 处理自定义API的特殊详情页
async function handleCustomApiSpecialDetail(id, customApi) {
    try {
        // 构建详情页URL
        const detailUrl = `${customApi}/index.php/vod/detail/id/${id}.html`;
        
        // 添加超时处理
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);
        
        // 添加鉴权参数到代理URL
        const proxiedUrl = await window.ProxyAuth?.addAuthToProxyUrl ? 
            await window.ProxyAuth.addAuthToProxyUrl(PROXY_URL + encodeURIComponent(detailUrl)) :
            PROXY_URL + encodeURIComponent(detailUrl);
            
        // 获取详情页HTML
        const response = await fetch(proxiedUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
            },
            signal: controller.signal
        });
        
        clearTimeout(timeoutId);
        
        if (!response.ok) {
            throw new Error(`自定义API详情页请求失败: ${response.status}`);
        }
        
        // 获取HTML内容
        const html = await response.text();
        
        // 使用通用模式提取m3u8链接
        const generalPattern = /\$(https?:\/\/[^"'\s]+?\.m3u8)/g;
        let matches = html.match(generalPattern) || [];
        
        // 处理链接
        matches = matches.map(link => {
            link = link.substring(1, link.length);
            const parenIndex = link.indexOf('(');
            return parenIndex > 0 ? link.substring(0, parenIndex) : link;
        });
        
        // 提取基本信息
        const titleMatch = html.match(/<h1[^>]*>([^<]+)<\/h1>/);
        const titleText = titleMatch ? titleMatch[1].trim() : '';
        
        const descMatch = html.match(/<div[^>]*class=["']sketch["'][^>]*>([\s\S]*?)<\/div>/);
        const descText = descMatch ? descMatch[1].replace(/<[^>]+>/g, ' ').trim() : '';
        
        return JSON.stringify({
            code: 200,
            episodes: matches,
            detailUrl: detailUrl,
            videoInfo: {
                title: titleText,
                desc: descText,
                source_name: '自定义源',
                source_code: 'custom'
            }
        });
    } catch (error) {
        console.error(`自定义API详情获取失败:`, error);
        throw error;
    }
}

// 通用特殊源详情处理函数
async function handleSpecialSourceDetail(id, sourceCode) {
    try {
        // 构建详情页URL（使用配置中的detail URL而不是api URL）
        const detailUrl = `${API_SITES[sourceCode].detail}/index.php/vod/detail/id/${id}.html`;
        
        // HTML 详情页与 CMS JSON 接口并行发起：
        //   - 详情页能给出直链 m3u8（省一次播放前解析），但有些站点详情页很慢（实测 40s+）
        //   - JSON 接口稳定且快，还能补上海报、类型、年份等完整信息
        // 所以两边都发，HTML 限时 5 秒，最后用 JSON 的元数据补全。
        const htmlTask = fetchDetailPageEpisodes(id, sourceCode, detailUrl).catch((e) => {
            console.warn(`${API_SITES[sourceCode].name} 详情页抓取失败:`, e && e.message);
            return null;
        });
        const jsonTask = fetchEpisodesFromApi(id, sourceCode).catch((e) => {
            console.warn(`${API_SITES[sourceCode].name} CMS 接口获取失败:`, e && e.message);
            return null;
        });
        
        const [html, json] = await Promise.all([
            withTimeout(htmlTask, HTML_DETAIL_TIMEOUT, '详情页').catch(() => null),
            withTimeout(jsonTask, JSON_DETAIL_TIMEOUT, 'CMS 接口').catch(() => null),
        ]);
        
        // 优先用详情页解析出的播放地址（直链 m3u8），否则用 CMS 接口的
        let episodes = (html && html.episodes.length) ? html.episodes : (json ? json.episodes : []);
        
        if (!episodes.length) {
            // 两条路都没拿到剧集，再给慢的那条一次机会
            const lateHtml = await htmlTask.catch(() => null);
            const lateJson = await jsonTask.catch(() => null);
            if (lateHtml && lateHtml.episodes.length) episodes = lateHtml.episodes;
            else if (lateJson && lateJson.episodes.length) episodes = lateJson.episodes;
        }
        
        if (!episodes.length) {
            throw new Error('未获取到播放地址');
        }
        
        // 元数据优先用 CMS 接口的（更完整：海报/类型/年份/主演），HTML 的作补充
        const videoInfo = Object.assign(
            { title: '', desc: '' },
            (html && html.videoInfo) || {},
            (json && json.videoInfo) || {}
        );
        
        return JSON.stringify({
            code: 200,
            episodes: episodes,
            detailUrl: (json && json.detailUrl) || detailUrl,
            videoInfo: videoInfo
        });
    } catch (error) {
        console.error(`${API_SITES[sourceCode].name}详情获取失败:`, error);
        throw error;
    }
}

// 抓 HTML 详情页并解析播放地址
async function fetchDetailPageEpisodes(id, sourceCode, detailUrl) {
    // 添加超时处理
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), HTML_DETAIL_TIMEOUT);
    
    try {
        // 添加鉴权参数到代理URL
        const proxiedUrl = await window.ProxyAuth?.addAuthToProxyUrl ? 
            await window.ProxyAuth.addAuthToProxyUrl(PROXY_URL + encodeURIComponent(detailUrl)) :
            PROXY_URL + encodeURIComponent(detailUrl);
            
        // 获取详情页HTML
        const response = await fetch(proxiedUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
            },
            signal: controller.signal
        });
        
        clearTimeout(timeoutId);
        
        if (!response.ok) {
            throw new Error(`详情页请求失败: ${response.status}`);
        }
        
        // 获取HTML内容
        const html = await response.text();
        
        // 根据不同源类型使用不同的正则表达式
        let matches = [];
        
        if (sourceCode === 'ffzy') {
            // 非凡影视使用特定的正则表达式
            const ffzyPattern = /\$(https?:\/\/[^"'\s]+?\/\d{8}\/\d+_[a-f0-9]+\/index\.m3u8)/g;
            matches = html.match(ffzyPattern) || [];
        }
        
        // 如果没有找到链接或者是其他源类型，尝试一个更通用的模式
        if (matches.length === 0) {
            // 常见两种写法：第01集$https://xxx/index.m3u8 与 第01集$(https://xxx/index.m3u8)
            const generalPattern = /\$(https?:\/\/[^"'\s]+?\.m3u8)/g;
            matches = html.match(generalPattern) || [];
            if (matches.length === 0) {
                const parenPattern = /\$\((https?:\/\/[^"'\s()]+?\.m3u8)\)/g;
                matches = html.match(parenPattern) || [];
            }
        }
        // 去重处理，避免一个播放源多集显示
        matches = [...new Set(matches)];
        // 处理链接
        matches = matches.map(link => {
            link = link.substring(1, link.length);
            const parenIndex = link.indexOf('(');
            return parenIndex > 0 ? link.substring(0, parenIndex) : link;
        });
        
        // 提取可能存在的标题、简介等基本信息
        const titleMatch = html.match(/<h1[^>]*>([^<]+)<\/h1>/);
        const titleText = titleMatch ? titleMatch[1].trim() : '';
        
        const descMatch = html.match(/<div[^>]*class=["']sketch["'][^>]*>([\s\S]*?)<\/div>/);
        const descText = descMatch ? descMatch[1].replace(/<[^>]+>/g, ' ').trim() : '';
        
        return {
            episodes: matches,
            detailUrl: detailUrl,
            videoInfo: {
                title: titleText,
                desc: descText,
                source_name: API_SITES[sourceCode].name,
                source_code: sourceCode
            }
        };
    } catch (htmlError) {
        clearTimeout(timeoutId);
        throw htmlError;
    }
}

// 处理聚合搜索
async function handleAggregatedSearch(searchQuery) {
    // 获取可用的API源列表（排除aggregated和custom）
    const availableSources = Object.keys(API_SITES).filter(key => 
        key !== 'aggregated' && key !== 'custom'
    );
    
    if (availableSources.length === 0) {
        throw new Error('没有可用的API源');
    }
    
    // 创建所有API源的搜索请求
    const searchPromises = availableSources.map(async (source) => {
        try {
            const apiUrl = `${API_SITES[source].api}${API_CONFIG.search.path}${encodeURIComponent(searchQuery)}`;
            
            // 使用Promise.race添加超时处理
            const timeoutPromise = new Promise((_, reject) => 
                setTimeout(() => reject(new Error(`${source}源搜索超时`)), 8000)
            );
            
            // 添加鉴权参数到代理URL
            const proxiedUrl = await window.ProxyAuth?.addAuthToProxyUrl ? 
                await window.ProxyAuth.addAuthToProxyUrl(PROXY_URL + encodeURIComponent(apiUrl)) :
                PROXY_URL + encodeURIComponent(apiUrl);
            
            const fetchPromise = fetch(proxiedUrl, {
                headers: API_CONFIG.search.headers
            });
            
            const response = await Promise.race([fetchPromise, timeoutPromise]);
            
            if (!response.ok) {
                throw new Error(`${source}源请求失败: ${response.status}`);
            }
            
            const data = await response.json();
            
            if (!data || !Array.isArray(data.list)) {
                throw new Error(`${source}源返回的数据格式无效`);
            }
            
            // 为搜索结果添加源信息
            const results = data.list.map(item => ({
                ...item,
                source_name: API_SITES[source].name,
                source_code: source
            }));
            
            return results;
        } catch (error) {
            console.warn(`${source}源搜索失败:`, error);
            return []; // 返回空数组表示该源搜索失败
        }
    });
    
    try {
        // 并行执行所有搜索请求
        const resultsArray = await Promise.all(searchPromises);
        
        // 合并所有结果
        let allResults = [];
        resultsArray.forEach(results => {
            if (Array.isArray(results) && results.length > 0) {
                allResults = allResults.concat(results);
            }
        });
        
        // 如果没有搜索结果，返回空结果
        if (allResults.length === 0) {
            return JSON.stringify({
                code: 200,
                list: [],
                msg: '所有源均无搜索结果'
            });
        }
        
        // 去重（根据vod_id和source_code组合）
        const uniqueResults = [];
        const seen = new Set();
        
        allResults.forEach(item => {
            const key = `${item.source_code}_${item.vod_id}`;
            if (!seen.has(key)) {
                seen.add(key);
                uniqueResults.push(item);
            }
        });
        
        // 按照视频名称和来源排序
        uniqueResults.sort((a, b) => {
            // 首先按照视频名称排序
            const nameCompare = (a.vod_name || '').localeCompare(b.vod_name || '');
            if (nameCompare !== 0) return nameCompare;
            
            // 如果名称相同，则按照来源排序
            return (a.source_name || '').localeCompare(b.source_name || '');
        });
        
        return JSON.stringify({
            code: 200,
            list: uniqueResults,
        });
    } catch (error) {
        console.error('聚合搜索处理错误:', error);
        return JSON.stringify({
            code: 400,
            msg: '聚合搜索处理失败: ' + error.message,
            list: []
        });
    }
}

// 处理多个自定义API源的聚合搜索
async function handleMultipleCustomSearch(searchQuery, customApiUrls) {
    // 解析自定义API列表
    const apiUrls = customApiUrls.split(CUSTOM_API_CONFIG.separator)
        .map(url => url.trim())
        .filter(url => url.length > 0 && /^https?:\/\//.test(url))
        .slice(0, CUSTOM_API_CONFIG.maxSources);
    
    if (apiUrls.length === 0) {
        throw new Error('没有提供有效的自定义API地址');
    }
    
    // 为每个API创建搜索请求
    const searchPromises = apiUrls.map(async (apiUrl, index) => {
        try {
            const fullUrl = `${apiUrl}${API_CONFIG.search.path}${encodeURIComponent(searchQuery)}`;
            
            // 使用Promise.race添加超时处理
            const timeoutPromise = new Promise((_, reject) => 
                setTimeout(() => reject(new Error(`自定义API ${index+1} 搜索超时`)), 8000)
            );
            
            // 添加鉴权参数到代理URL
            const proxiedUrl = await window.ProxyAuth?.addAuthToProxyUrl ? 
                await window.ProxyAuth.addAuthToProxyUrl(PROXY_URL + encodeURIComponent(fullUrl)) :
                PROXY_URL + encodeURIComponent(fullUrl);
            
            const fetchPromise = fetch(proxiedUrl, {
                headers: API_CONFIG.search.headers
            });
            
            const response = await Promise.race([fetchPromise, timeoutPromise]);
            
            if (!response.ok) {
                throw new Error(`自定义API ${index+1} 请求失败: ${response.status}`);
            }
            
            const data = await response.json();
            
            if (!data || !Array.isArray(data.list)) {
                throw new Error(`自定义API ${index+1} 返回的数据格式无效`);
            }
            
            // 为搜索结果添加源信息
            const results = data.list.map(item => ({
                ...item,
                source_name: `${CUSTOM_API_CONFIG.namePrefix}${index+1}`,
                source_code: 'custom',
                api_url: apiUrl // 保存API URL以便详情获取
            }));
            
            return results;
        } catch (error) {
            console.warn(`自定义API ${index+1} 搜索失败:`, error);
            return []; // 返回空数组表示该源搜索失败
        }
    });
    
    try {
        // 并行执行所有搜索请求
        const resultsArray = await Promise.all(searchPromises);
        
        // 合并所有结果
        let allResults = [];
        resultsArray.forEach(results => {
            if (Array.isArray(results) && results.length > 0) {
                allResults = allResults.concat(results);
            }
        });
        
        // 如果没有搜索结果，返回空结果
        if (allResults.length === 0) {
            return JSON.stringify({
                code: 200,
                list: [],
                msg: '所有自定义API源均无搜索结果'
            });
        }
        
        // 去重（根据vod_id和api_url组合）
        const uniqueResults = [];
        const seen = new Set();
        
        allResults.forEach(item => {
            const key = `${item.api_url || ''}_${item.vod_id}`;
            if (!seen.has(key)) {
                seen.add(key);
                uniqueResults.push(item);
            }
        });
        
        return JSON.stringify({
            code: 200,
            list: uniqueResults,
        });
    } catch (error) {
        console.error('自定义API聚合搜索处理错误:', error);
        return JSON.stringify({
            code: 400,
            msg: '自定义API聚合搜索处理失败: ' + error.message,
            list: []
        });
    }
}

// 拦截API请求
(function() {
    const originalFetch = window.fetch;
    
    window.fetch = async function(input, init) {
        const requestUrl = typeof input === 'string' ? new URL(input, window.location.origin) : input.url;
        
        if (requestUrl.pathname.startsWith('/api/')) {
            if (window.isPasswordProtected && window.isPasswordVerified) {
                if (window.isPasswordProtected() && !window.isPasswordVerified()) {
                    return;
                }
            }
            try {
                const data = await handleApiRequest(requestUrl);
                return new Response(data, {
                    headers: {
                        'Content-Type': 'application/json',
                        'Access-Control-Allow-Origin': '*',
                    },
                });
            } catch (error) {
                return new Response(JSON.stringify({
                    code: 500,
                    msg: '服务器内部错误',
                }), {
                    status: 500,
                    headers: {
                        'Content-Type': 'application/json',
                    },
                });
            }
        }
        
        // 非API请求使用原始fetch
        return originalFetch.apply(this, arguments);
    };
})();

async function testSiteAvailability(apiUrl) {
    try {
        // 使用更简单的测试查询
        const response = await fetch('/api/search?wd=test&customApi=' + encodeURIComponent(apiUrl), {
            // 添加超时
            signal: AbortSignal.timeout(5000)
        });
        
        // 检查响应状态
        if (!response.ok) {
            return false;
        }
        
        const data = await response.json();
        
        // 检查API响应的有效性
        return data && data.code !== 400 && Array.isArray(data.list);
    } catch (error) {
        console.error('站点可用性测试失败:', error);
        return false;
    }
}

// ===== 源测速（用于「一键优选」）=====
// 走本站代理发起真实请求，量的是「Cloudflare 边缘 → 源站」的耗时，
// 与用户实际搜索时的体感一致（搜索同样走这个代理）。
// 两点注意：
//   1. 带 nocache=1 跳过 KV 缓存——否则量到的是缓存命中；顺带也不占 KV 写配额
//   2. 并发别开太大、请求之间留间隔，否则容易把源站风控打出来
const SPEED_TEST_CONFIG = {
    keyword: '庆余年',   // 固定关键词，保证每轮负载一致
    timeout: 10000,       // 单源超时
    concurrency: 3,       // 并发数
    interval: 400,        // 同一批相邻请求的间隔（毫秒）
};

/**
 * 判断某个源的「资源库」本身是不是空的。
 * 关键词搜不到有两种可能：库里没这个词，或者库整个是空的。
 * 后者搜什么都是 0 条，不该被选进优选，所以再发一次不带关键词的请求确认一下。
 * 返回 true = 库是空的；false = 库里有内容；null = 判断不出来（按未知处理，不排除）。
 */
async function checkLibraryEmpty(api, cfg) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeout);
    try {
        // 同样不带额外参数（理由见 speedTestSources 里的注释）
        const target = `${api}?ac=list`;
        const proxyUrl = PROXY_URL + encodeURIComponent(target) + '?nocache=1';
        const authedUrl = await window.ProxyAuth?.addAuthToProxyUrl
            ? await window.ProxyAuth.addAuthToProxyUrl(proxyUrl)
            : proxyUrl;

        const res = await fetch(authedUrl, {
            headers: API_CONFIG.search.headers,
            signal: controller.signal,
        });
        if (!res.ok) return null;
        let data = null;
        try { data = await res.json(); } catch (e) { data = null; }
        if (!data) return null;

        const total = Number(data.total || 0);
        const listLen = Array.isArray(data.list) ? data.list.length : 0;
        return (total > 0 || listLen > 0) ? false : true; // true = 空库
    } catch (e) {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 测速一批源
 * @param {string[]|Object} sources 源 key 数组，或 API_SITES 这样的对象
 * @param {Object} options { keyword, timeout, concurrency, interval, signal, onProgress }
 * @returns {Promise<Array>} [{ key, name, api, ms, ok, count, empty, error }]，可用的排前面并按耗时升序
 */
async function speedTestSources(sources, options = {}) {
    const cfg = Object.assign({}, SPEED_TEST_CONFIG, options);
    const keys = Array.isArray(sources) ? sources.slice() : Object.keys(sources || {});
    const results = [];
    let cursor = 0;
    let stopped = false;

    const testOne = async (key) => {
        // 传入的可能是 key 数组，这时从全局 API_SITES 里取接口地址与名称
        const site = (sources && !Array.isArray(sources) && sources[key])
            ? sources[key]
            : (typeof API_SITES !== 'undefined' && API_SITES[key]) ? API_SITES[key] : null;
        const api = (site && site.api) || key;
        const name = (site && site.name) || key;
        const row = { key, name, api, ms: 0, ok: false, count: 0, empty: null, error: '' };

        // 注意：这里刻意不追加任何额外参数（比如时间戳 t=）。
        // 实测部分 MacCMS 采集站只要多带一个陌生参数就会返回空列表（total=0），
        // 那样的测速结果全是假的。所以请求形状必须和真实搜索完全一致。
        const target = `${api}${API_CONFIG.search.path}${encodeURIComponent(cfg.keyword)}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), cfg.timeout);
        const t0 = Date.now();

        try {
            const proxyUrl = PROXY_URL + encodeURIComponent(target) + '?nocache=1';
            const authedUrl = await window.ProxyAuth?.addAuthToProxyUrl
                ? await window.ProxyAuth.addAuthToProxyUrl(proxyUrl)
                : proxyUrl;

            const res = await fetch(authedUrl, {
                headers: API_CONFIG.search.headers,
                signal: controller.signal,
            });
            row.ms = Date.now() - t0;

            if (!res.ok) {
                row.error = 'HTTP ' + res.status;
            } else {
                let data = null;
                try {
                    data = await res.json();
                } catch (e) {
                    data = null; // 不是合法 JSON，视为不可用
                }
                if (data && Array.isArray(data.list)) {
                    row.ok = true;
                    row.count = data.list.length;
                } else {
                    row.error = '返回格式无效';
                }
            }
        } catch (e) {
            row.ms = Date.now() - t0;
            if (e && e.name === 'AbortError') row.error = '超时';
            else row.error = (e && e.message) ? String(e.message).slice(0, 50) : '请求失败';
        } finally {
            clearTimeout(timer);
        }

        results.push(row);

        // 关键词搜不到结果的源，再确认一下是不是库本身空了
        if (row.ok && row.count === 0 && cfg.checkEmpty !== false) {
            row.empty = await checkLibraryEmpty(row.api, cfg);
            if (row.empty === true) row.error = '资源库为空';
        }

        if (typeof cfg.onProgress === 'function') {
            try { cfg.onProgress(row, results.length, keys.length); } catch (e) { /* 进度回调出错不影响测速 */ }
        }
        return row;
    };

    const worker = async () => {
        while (!stopped) {
            if (cfg.signal && cfg.signal.aborted) { stopped = true; break; }
            const i = cursor++;
            if (i >= keys.length) break;
            await testOne(keys[i]);
            await new Promise((resolve) => setTimeout(resolve, cfg.interval));
        }
    };

    const workerCount = Math.max(1, Math.min(cfg.concurrency, keys.length || 1));
    const workers = [];
    for (let i = 0; i < workerCount; i++) workers.push(worker());
    await Promise.all(workers);

    // 可用的排前面；同为可用时空库的排最后；再按耗时升序
    results.sort((a, b) => {
        const okDiff = Number(b.ok) - Number(a.ok);
        if (okDiff) return okDiff;
        const emptyDiff = Number(a.empty === true) - Number(b.empty === true); // 空库的排后面
        if (emptyDiff) return emptyDiff;
        return a.ms - b.ms;
    });
    return results;
}

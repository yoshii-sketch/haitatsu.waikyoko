"use strict";

// ========================================
// 基本設定
// ========================================

const $ = id => document.getElementById(id);

const STORE = "deliveryTrackerHouses";
const REG_STORE = "deliveryRegistrationVisible";

const STOP_SECONDS = 3;
const MATCH_METERS = 15;
const MAX_ACCURACY = 20;
const MAX_GAP_MS = 10000;


// ========================================
// データ・状態
// ========================================

let houses = loadHouses();

let map;
let houseLayer;
let stopLayer;

let plannedLine;
let actualLine;

let currentDot;
let accuracyCircle;
let draftPin;

let latest = null;

let tracking = false;
let following = false;

let currentIndex = 0;
let planVisible = true;

let route = [];
let stops = [];

let prevFix = null;

let anchor = null;
let anchorTime = null;

let stopLatched = false;
let updates = 0;

let selected = null;
let session = [];


// ========================================
// ID生成
// ========================================

function newId() {

    if (
        globalThis.crypto &&
        crypto.randomUUID
    ) {
        return crypto.randomUUID();
    }

    return (
        String(Date.now()) +
        Math.random().toString(36).slice(2)
    );
}


// ========================================
// 配達先読込
// ========================================

function loadHouses() {

    try {

        const data = JSON.parse(
            localStorage.getItem(STORE) || "[]"
        );

        if (!Array.isArray(data)) {
            return [];
        }

        return data
            .filter(h =>
                Number.isFinite(Number(h.lat)) &&
                Number.isFinite(Number(h.lng))
            )
            .map(h => ({

                ...h,

                id: String(h.id ?? newId()),

                lat: Number(h.lat),
                lng: Number(h.lng),

                note: String(
                    h.note ?? h.address ?? ""
                )

            }));

    } catch (error) {

        console.error(
            "配達先読込エラー",
            error
        );

        return [];
    }
}


// ========================================
// 配達先保存
// ========================================

function save() {

    try {

        localStorage.setItem(
            STORE,
            JSON.stringify(houses)
        );

    } catch (error) {

        alert(
            "配達先を保存できませんでした：" +
            error.message
        );
    }
}


// ========================================
// 2地点間距離（m）
// ========================================

function dist(a, b) {

    const rad = Math.PI / 180;
    const R = 6371000;

    const dLat =
        (b.lat - a.lat) * rad;

    const dLng =
        (b.lng - a.lng) * rad;

    const x =
        Math.sin(dLat / 2) ** 2 +

        Math.cos(a.lat * rad) *
        Math.cos(b.lat * rad) *

        Math.sin(dLng / 2) ** 2;

    return 2 * R * Math.atan2(
        Math.sqrt(x),
        Math.sqrt(1 - x)
    );
}


// ========================================
// メッセージ表示
// ========================================

function message(text) {

    $("deliveryMessage").textContent = text;
}


// ========================================
// 地図初期化
// ========================================

function initMap() {

    map = L.map("map").setView(
        [36.2048, 138.2529],
        5
    );

    L.tileLayer(
        "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        {
            maxZoom: 19,

            attribution:
                "&copy; OpenStreetMap contributors"
        }
    ).addTo(map);

    houseLayer = L.layerGroup().addTo(map);
    stopLayer = L.layerGroup().addTo(map);

    actualLine = L.polyline(
        [],
        {
            color: "#126ce1",
            weight: 5
        }
    ).addTo(map);

    plannedLine = L.polyline(
        [],
        {
            color: "#7543a6",
            weight: 4,
            dashArray: "8 8"
        }
    ).addTo(map);

    // 地図タップで仮ピン
    map.on("click", event => {

        if (
            tracking ||
            !$("registrationToggle").checked
        ) {
            return;
        }

        setDraft(
            event.latlng.lat,
            event.latlng.lng
        );
    });

    // 手動操作で追尾停止
    map.on("dragstart", () => {

        if (tracking) {

            following = false;
            updateFollow();
        }
    });

    map.on("zoomstart", () => {

        if (tracking) {

            following = false;
            updateFollow();
        }
    });
}


// ========================================
// 配達先一覧
// ========================================

function refreshHouses() {

    houseLayer.clearLayers();

    $("houseList").replaceChildren();

    $("houseCount").textContent =
        houses.length + "件";

    houses.forEach((house, index) => {

        const marker = L.marker([
            house.lat,
            house.lng
        ]);

        const popup = document.createElement("div");
        popup.textContent =
            `${index + 1}. ${house.name}`;

        marker.bindPopup(popup);
        marker.addTo(houseLayer);

        const li =
            document.createElement("li");

        li.className = "houseItem";

        const title =
            document.createElement("strong");

        title.textContent =
            `${index + 1}. ${house.name}`;

        const note =
            document.createElement("small");

        note.textContent =
            house.note || "備考なし";

        const buttons =
            document.createElement("div");

        buttons.className = "houseActions";

        const actions = [

            ["↑", () => reorder(index, -1)],

            ["↓", () => reorder(index, 1)],

            [
                "表示",
                () => map.setView(
                    [house.lat, house.lng],
                    18
                )
            ],

            [
                "削除",
                () => removeHouse(house.id)
            ]

        ];

        actions.forEach(
            ([text, handler], buttonIndex) => {

                const button =
                    document.createElement("button");

                button.type = "button";
                button.textContent = text;

                button.className =
                    buttonIndex === 3
                        ? "red"
                        : buttonIndex === 2
                            ? "blue"
                            : "purple";

                button.disabled =
                    (
                        buttonIndex === 0 &&
                        index === 0
                    ) ||
                    (
                        buttonIndex === 1 &&
                        index === houses.length - 1
                    );

                button.addEventListener(
                    "click",
                    handler
                );

                buttons.appendChild(button);
            }
        );

        li.append(
            title,
            note,
            buttons
        );

        $("houseList").appendChild(li);
    });

    refreshPlan();
}


// ========================================
// 手動順路の並べ替え
// ========================================

function reorder(index, direction) {

    const nextIndex =
        index + direction;

    if (
        nextIndex < 0 ||
        nextIndex >= houses.length
    ) {
        return;
    }

    [
        houses[index],
        houses[nextIndex]
    ] = [
        houses[nextIndex],
        houses[index]
    ];

    save();
    refreshHouses();
}


// ========================================
// 配達先削除
// ========================================

function removeHouse(id) {

    const house =
        houses.find(h => h.id === id);

    if (!house) {
        return;
    }

    if (
        !confirm(
            `「${house.name}」を削除しますか？`
        )
    ) {
        return;
    }

    houses =
        houses.filter(h => h.id !== id);

    save();
    refreshHouses();
}


// ========================================
// 手動順路表示
// ========================================

function refreshPlan() {

    const points = planVisible
        ? houses.map(h => [
            h.lat,
            h.lng
        ])
        : [];

    plannedLine.setLatLngs(points);
}


// ========================================
// 仮ピン
// ========================================

function setDraft(lat, lng, accuracy = null) {

    selected = {
        lat,
        lng,
        accuracy
    };

    if (!draftPin) {

        draftPin = L.marker(
            [lat, lng],
            {
                draggable: true
            }
        ).addTo(map);

        draftPin.on("dragend", () => {

            const position =
                draftPin.getLatLng();

            setDraft(
                position.lat,
                position.lng
            );
        });

    } else {

        draftPin.setLatLng([
            lat,
            lng
        ]);
    }

    $("selectedPosition").textContent =
        `登録位置：${lat.toFixed(7)}, ${lng.toFixed(7)}` +
        (
            accuracy === null
                ? "（手動指定）"
                : `（GPS精度 ${accuracy.toFixed(1)}m）`
        );

    $("registerBtn").disabled = false;
}


// ========================================
// 仮ピン初期化
// ========================================

function resetDraft() {

    selected = null;

    $("registerBtn").disabled = true;

    $("selectedPosition").textContent =
        "登録位置：未選択";

    if (draftPin) {

        map.removeLayer(draftPin);
        draftPin = null;
    }
}


// ========================================
// 追尾状態
// ========================================

function updateFollow() {

    $("followStatus").textContent =
        tracking
            ? (
                following
                    ? "追尾：ON"
                    : "追尾：一時停止"
            )
            : "追尾：OFF";
}


// ========================================
// 画面モード切り替え
// ========================================

function updateMode() {

    const deliveryMode = tracking;

    $("normalView").hidden = deliveryMode;
    $("normalExtras").hidden = deliveryMode;

    $("deliveryView").hidden =
        !deliveryMode;

    $("deliveryControls").hidden =
        !deliveryMode;

    $("modeLabel").textContent =
        deliveryMode
            ? "配達モード"
            : "通常モード";

    updateFollow();

    setTimeout(() => {

        map.invalidateSize();

    }, 80);
}


// ========================================
// 次の目的地表示
// ========================================

function refreshDestination() {

    const house =
        houses[currentIndex];

    $("destinationIndex").textContent =
        house
            ? `目的地 ${currentIndex + 1} / ${houses.length}`
            : "目的地なし";

    $("destinationName").textContent =
        house
            ? house.name
            : "配達先が登録されていません";

    $("destinationNote").textContent =
        house
            ? (
                house.note || "備考なし"
            )
            : "";

    const state =
        house
            ? session[currentIndex]
            : "none";

    if (state === "delivered") {

        $("destinationState").textContent =
            "✓ 配達完了";

    } else if (state === "stopped") {

        $("destinationState").textContent =
            "● 停止確認済み（投函は未確認）";

    } else {

        $("destinationState").textContent =
            house
                ? "○ 未確認"
                : "";
    }

    const delivered =
        session.filter(
            s => s === "delivered"
        ).length;

    const stopped =
        session.filter(
            s => s === "stopped"
        ).length;

    const pending =
        houses.length - delivered - stopped;

    $("deliverySummary").textContent =
        `配達完了 ${delivered}件 / ` +
        `停止確認のみ ${stopped}件 / ` +
        `未確認 ${pending}件`;

    $("prevBtn").disabled =
        currentIndex <= 0;

    $("nextBtn").disabled =
        currentIndex >= houses.length - 1;

    $("deliveredBtn").disabled =
        !house;
}


// ========================================
// 次の未確認配達先
// ========================================

function nextPending(from) {

    for (
        let i = from + 1;
        i < houses.length;
        i++
    ) {

        if (
            session[i] !== "delivered" &&
            session[i] !== "stopped"
        ) {
            return i;
        }
    }

    return -1;
}


// ========================================
// 配達開始
// ========================================

function start() {

    if (!houses.length) {

        alert(
            "先に配達先を登録してください。"
        );

        return;
    }

    if (
        stops.length > 0 ||
        route.length > 0
    ) {

        const confirmed = confirm(
            "新しい配達を開始します。\n" +
            "前回の移動・停止履歴は消去されます。\n" +
            "続けますか？"
        );

        if (!confirmed) {
            return;
        }
    }

    clearTrack(false);

    session =
        houses.map(() => "pending");

    currentIndex = 0;

    tracking = true;
    following = true;

    updateMode();
    refreshDestination();

    message(
        "停止検知では「停止確認済み」となります。" +
        "配達完了は手動で確定してください。"
    );

    if (latest) {

        map.setView(
            [latest.lat, latest.lng],
            18
        );
    }

    navigator.vibrate?.(100);
}


// ========================================
// 配達終了
// ========================================

function end() {

    tracking = false;
    following = false;

    anchor = null;
    prevFix = null;

    updateMode();

    const delivered =
        session.filter(
            s => s === "delivered"
        ).length;

    const stopped =
        session.filter(
            s => s === "stopped"
        ).length;

    const pendingNames =
        houses
            .filter(
                (h, i) =>
                    session[i] !== "delivered"
            )
            .map(h => h.name);

    $("lastResult").textContent =
        `配達終了：完了 ${delivered}/${houses.length}件、` +
        `停止確認のみ ${stopped}件。` +
        `配達未完了：` +
        (
            pendingNames.length
                ? pendingNames.join("、")
                : "なし"
        );
}


// ========================================
// 履歴消去
// ========================================

function clearTrack(ask = true) {

    if (ask) {

        const confirmed = confirm(
            "青い移動ルートと赤い停止地点を消去しますか？\n" +
            "配達先は残ります。"
        );

        if (!confirmed) {
            return;
        }
    }

    route = [];
    stops = [];

    actualLine.setLatLngs([]);
    stopLayer.clearLayers();

    prevFix = null;
    anchor = null;
    anchorTime = null;

    stopLatched = false;

    $("stopCount").textContent =
        "停止地点数：0";
}


// ========================================
// 配達完了（手動）
// ========================================

function confirmDelivered() {

    if (!houses[currentIndex]) {
        return;
    }

    session[currentIndex] =
        "delivered";

    const next =
        nextPending(currentIndex);

    if (next >= 0) {
        currentIndex = next;
    }

    refreshDestination();

    message(
        "配達完了を記録しました。"
    );

    navigator.vibrate?.(100);
}


// ========================================
// 停止地点記録
// ========================================

function markStop(position) {

    if (
        !tracking ||
        stopLatched
    ) {
        return;
    }

    stopLatched = true;

    stops.push({

        lat: position.lat,
        lng: position.lng,

        time: Date.now()

    });

    L.circleMarker(
        [position.lat, position.lng],
        {
            radius: 8,
            color: "#b91c1c",
            fillColor: "#ef4444",
            fillOpacity: 0.8
        }
    )
    .bindPopup("3秒停止候補")
    .addTo(stopLayer);

    $("stopCount").textContent =
        `停止地点数：${stops.length}`;

    // 15m以内の未確認配達先を探す
    const candidates =
        houses
            .map((house, index) => ({

                index,

                distance:
                    dist(position, house)

            }))
            .filter(item =>

                item.distance <= MATCH_METERS &&

                session[item.index] === "pending"

            )
            .sort(
                (a, b) =>
                    a.distance - b.distance
            );

    if (!candidates.length) {
        return;
    }

    // 最も近い1件だけ確認
    const index =
        candidates[0].index;

    session[index] = "stopped";

    const next =
        nextPending(index);

    if (next >= 0) {

        currentIndex = next;

    } else {

        currentIndex = index;
    }

    refreshDestination();

    message(
        `「${houses[index].name}」付近で停止を検出しました。` +
        "投函完了ではありません。"
    );

    navigator.vibrate?.([
        160, 70, 160
    ]);
}


// ========================================
// GPS更新
// ========================================

function onFix(position) {

    const current = {

        lat:
            position.coords.latitude,

        lng:
            position.coords.longitude,

        accuracy:
            position.coords.accuracy,

        time:
            position.timestamp || Date.now()

    };

    latest = current;
    updates++;

    $("gpsInfo").textContent =
        `緯度 ${current.lat.toFixed(6)} / ` +
        `経度 ${current.lng.toFixed(6)} / ` +
        `精度 ${current.accuracy.toFixed(1)}m / ` +
        `更新 ${updates}回`;

    // 現在位置マーカー
    if (!currentDot) {

        currentDot = L.circleMarker(
            [current.lat, current.lng],
            {
                radius: 8,
                color: "#ffffff",
                weight: 2,
                fillColor: "#126ce1",
                fillOpacity: 1
            }
        ).addTo(map);

        accuracyCircle = L.circle(
            [current.lat, current.lng],
            {
                radius: current.accuracy,
                color: "#126ce1",
                weight: 1,
                fillOpacity: 0.08
            }
        ).addTo(map);

        map.setView(
            [current.lat, current.lng],
            17
        );

    } else {

        currentDot.setLatLng([
            current.lat,
            current.lng
        ]);

        accuracyCircle.setLatLng([
            current.lat,
            current.lng
        ]);

        accuracyCircle.setRadius(
            current.accuracy
        );
    }

    // 通常モードでは記録しない
    if (!tracking) {
        return;
    }

    // 青い移動ルート
    route.push([
        current.lat,
        current.lng
    ]);

    actualLine.setLatLngs(route);

    // 現在地追尾
    if (
        following &&
        dist(current, map.getCenter()) > 35
    ) {

        map.panTo([
            current.lat,
            current.lng
        ]);
    }

    // GPS更新間隔・精度を確認
    if (
        !prevFix ||

        current.time <= prevFix.time ||

        current.time - prevFix.time >
            MAX_GAP_MS ||

        current.accuracy > MAX_ACCURACY
    ) {

        anchor = current;
        anchorTime = current.time;

        stopLatched = false;
        prevFix = current;

        return;
    }

    const threshold =
        Math.max(
            6,
            Math.min(
                current.accuracy,
                10
            )
        );

    // 停止候補の基準点からの距離
    if (
        !anchor ||
        dist(anchor, current) > threshold
    ) {

        anchor = current;
        anchorTime = current.time;

        stopLatched = false;

    } else if (
        current.time - anchorTime >=
        STOP_SECONDS * 1000
    ) {

        markStop(current);
    }

    prevFix = current;
}


// ========================================
// GPSエラー
// ========================================

function onGpsError(error) {

    $("gpsInfo").textContent =
        "位置情報エラー：" +
        error.message;
}


// ========================================
// 登録フォームON/OFF
// ========================================

$("registrationToggle").checked =
    localStorage.getItem(REG_STORE) === "true";

$("registrationPanel").hidden =
    !$("registrationToggle").checked;

$("registrationToggle").addEventListener(
    "change",
    event => {

        const visible =
            event.target.checked;

        $("registrationPanel").hidden =
            !visible;

        localStorage.setItem(
            REG_STORE,
            String(visible)
        );
    }
);


// ========================================
// 現在地から登録
// ========================================

$("fromGpsBtn").addEventListener(
    "click",
    () => {

        if (!latest) {

            $("registrationMessage").textContent =
                "GPS取得待ちです。";

            return;
        }

        setDraft(
            latest.lat,
            latest.lng,
            latest.accuracy
        );

        map.setView(
            [latest.lat, latest.lng],
            18
        );
    }
);


// ========================================
// 地図から登録
// ========================================

$("fromMapBtn").addEventListener(
    "click",
    () => {

        const center = map.getCenter();

        setDraft(
            center.lat,
            center.lng
        );

        $("registrationMessage").textContent =
            "地図をタップするか、仮ピンをドラッグしてください。";
    }
);


// ========================================
// 配達先登録確定
// ========================================

$("registerBtn").addEventListener(
    "click",
    () => {

        const name =
            $("houseName").value.trim();

        if (!name || !selected) {

            $("registrationMessage").textContent =
                "配達先名と位置を指定してください。";

            return;
        }

        houses.push({

            id: newId(),

            name,

            note:
                $("houseNote").value.trim(),

            lat:
                selected.lat,

            lng:
                selected.lng
        });

        save();
        refreshHouses();
        resetDraft();

        $("houseName").value = "";
        $("houseNote").value = "";

        $("registrationMessage").textContent =
            `「${name}」を登録しました。`;
    }
);


// ========================================
// 順路表示
// ========================================

$("showPlanBtn").addEventListener(
    "click",
    () => {

        planVisible = true;
        refreshPlan();

        if (houses.length) {

            map.fitBounds(
                L.latLngBounds(
                    houses.map(h => [
                        h.lat,
                        h.lng
                    ])
                ),
                {
                    padding: [30, 30],
                    maxZoom: 18
                }
            );
        }
    }
);


// ========================================
// 順路非表示
// ========================================

$("hidePlanBtn").addEventListener(
    "click",
    () => {

        planVisible = false;
        refreshPlan();
    }
);


// ========================================
// 配達操作ボタン
// ========================================

$("startBtn").addEventListener(
    "click",
    start
);

$("endBtn").addEventListener(
    "click",
    end
);

$("clearBtn").addEventListener(
    "click",
    () => clearTrack(true)
);

$("deliveredBtn").addEventListener(
    "click",
    confirmDelivered
);


// ========================================
// 次の目的地へ
// ========================================

$("nextBtn").addEventListener(
    "click",
    () => {

        if (
            currentIndex < houses.length - 1
        ) {

            currentIndex++;

            refreshDestination();

            message(
                "未確認のまま次の目的地へ移動しました。"
            );
        }
    }
);


// ========================================
// 前の目的地へ
// ========================================

$("prevBtn").addEventListener(
    "click",
    () => {

        if (currentIndex > 0) {

            currentIndex--;

            refreshDestination();

            message(
                "前の目的地へ戻りました。"
            );
        }
    }
);


// ========================================
// 現在地へ戻る
// ========================================

$("followBtn").addEventListener(
    "click",
    () => {

        if (!latest) {

            alert(
                "GPS取得待ちです。"
            );

            return;
        }

        following = tracking;

        map.setView(
            [latest.lat, latest.lng],
            18
        );

        updateFollow();
    }
);


// ========================================
// 初期化・GPS監視開始
// ========================================

initMap();

refreshHouses();

updateMode();

if (navigator.geolocation) {

    navigator.geolocation.watchPosition(
        onFix,
        onGpsError,
        {
            enableHighAccuracy: true,
            maximumAge: 0,
            timeout: 10000
        }
    );

} else {

    $("gpsInfo").textContent =
        "このブラウザは位置情報に対応していません。";
}
